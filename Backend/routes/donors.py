from datetime import date, datetime, timedelta

from flask import Blueprint, jsonify, request
from flask_jwt_extended import jwt_required

from database.database import db
from database.models import Donor
from routes.auth import current_user, role_required


donor_bp = Blueprint(
    "donors",
    __name__,
    url_prefix="/api/donors",
)

VALID_BLOOD_TYPES = {
    "A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"
}


def error_response(message, status_code, **extra):
    payload = {
        "status": "error",
        "message": message,
    }
    payload.update(extra)
    return jsonify(payload), status_code


def normalize_blood_type(value):
    return str(value or "").strip().upper().replace("−", "-")


def parse_date(value, field_name):
    if not value:
        return None, None

    try:
        return datetime.strptime(str(value), "%Y-%m-%d").date(), None
    except ValueError:
        return None, f"{field_name} must use YYYY-MM-DD format"


def valid_coordinates(latitude, longitude):
    return -90 <= latitude <= 90 and -180 <= longitude <= 180


def donor_payload(donor):
    payload = donor.to_dict()
    payload["user_id"] = donor.user_id
    payload["eligibility"] = donor_eligibility_payload(donor)
    payload["impact"] = {
        "total_donations": donor.total_donations or 0,
        "estimated_lives_helped": (donor.total_donations or 0) * 3,
    }
    return payload


def donor_eligibility_payload(donor):
    if donor.last_donation_date is None:
        return {
            "eligible": True,
            "next_eligible_date": date.today().isoformat(),
            "days_remaining": 0,
        }

    next_eligible_date = donor.last_donation_date + timedelta(days=90)
    days_remaining = (next_eligible_date - date.today()).days

    return {
        "eligible": date.today() >= next_eligible_date,
        "last_donation_date": donor.last_donation_date.isoformat(),
        "next_eligible_date": next_eligible_date.isoformat(),
        "days_remaining": max(days_remaining, 0),
    }


def can_access_donor(donor, user):
    if not user:
        return False
    return user.role in {"admin", "hospital"} or donor.user_id == user.id


@donor_bp.route("/register", methods=["POST"])
@jwt_required()
def register_donor():
    """Create a Donor profile for the currently authenticated Donor user."""
    user = current_user()

    if not user:
        return error_response("Authenticated user was not found", 401)

    if user.role != "donor":
        return error_response("Only Donor accounts can create a Donor profile", 403)

    if Donor.query.filter_by(user_id=user.id).first():
        return error_response("A Donor profile already exists for this account", 409)

    data = request.get_json(silent=True) or {}
    required_fields = ["phone", "blood_type", "latitude", "longitude"]

    for field in required_fields:
        if data.get(field) in (None, ""):
            return error_response(f"{field} is required", 400)

    blood_type = normalize_blood_type(data.get("blood_type"))
    if blood_type not in VALID_BLOOD_TYPES:
        return error_response(
            "Invalid blood type",
            400,
            allowed_blood_types=sorted(VALID_BLOOD_TYPES),
        )

    try:
        latitude = float(data["latitude"])
        longitude = float(data["longitude"])
    except (TypeError, ValueError):
        return error_response("latitude and longitude must be numbers", 400)

    if not valid_coordinates(latitude, longitude):
        return error_response("latitude or longitude is outside the valid range", 400)

    last_donation_date, date_error = parse_date(
        data.get("last_donation_date"),
        "last_donation_date",
    )
    if date_error:
        return error_response(date_error, 400)

    donor = Donor(
        user_id=user.id,
        name=str(data.get("name") or user.name).strip(),
        phone=str(data["phone"]).strip(),
        blood_type=blood_type,
        latitude=latitude,
        longitude=longitude,
        last_donation_date=last_donation_date,
        total_donations=max(0, int(data.get("total_donations", 0))),
        opted_in_for_alerts=bool(data.get("opted_in_for_alerts", True)),
    )

    try:
        db.session.add(donor)
        db.session.commit()
    except Exception:
        db.session.rollback()
        raise

    return jsonify(
        {
            "status": "success",
            "message": "Donor profile registered successfully",
            "donor": donor_payload(donor),
        }
    ), 201


@donor_bp.route("", methods=["GET"])
@role_required("admin", "hospital")
def get_donors():
    """List Donors for authorized Hospital and Admin users only."""
    donors = Donor.query.order_by(Donor.created_at.desc()).all()

    return jsonify(
        {
            "status": "success",
            "count": len(donors),
            "donors": [donor_payload(donor) for donor in donors],
        }
    ), 200


@donor_bp.route("/me", methods=["GET"])
@jwt_required()
def get_my_donor_profile():
    user = current_user()

    if not user:
        return error_response("Authenticated user was not found", 401)

    if user.role != "donor":
        return error_response("This endpoint belongs to the Donor Portal", 403)

    donor = Donor.query.filter_by(user_id=user.id).first()
    if not donor:
        return error_response("Donor profile has not been created", 404)

    return jsonify(
        {
            "status": "success",
            "donor": donor_payload(donor),
        }
    ), 200


@donor_bp.route("/<int:donor_id>", methods=["GET"])
@jwt_required()
def get_donor(donor_id):
    donor = db.session.get(Donor, donor_id)
    user = current_user()

    if not donor:
        return error_response("Donor not found", 404)

    if not can_access_donor(donor, user):
        return error_response("You cannot access this Donor profile", 403)

    return jsonify(
        {
            "status": "success",
            "donor": donor_payload(donor),
        }
    ), 200


@donor_bp.route("/<int:donor_id>/eligibility", methods=["GET"])
@jwt_required()
def check_donor_eligibility(donor_id):
    donor = db.session.get(Donor, donor_id)
    user = current_user()

    if not donor:
        return error_response("Donor not found", 404)

    if not can_access_donor(donor, user):
        return error_response("You cannot access this Donor eligibility", 403)

    payload = donor_eligibility_payload(donor)
    payload.update(
        {
            "status": "success",
            "donor_id": donor.id,
        }
    )
    return jsonify(payload), 200


@donor_bp.route("/<int:donor_id>/donations", methods=["POST"])
@role_required("admin", "hospital")
def log_donation(donor_id):
    """Record a completed donation. Fixes the previous undefined user_id bug."""
    donor = db.session.get(Donor, donor_id)

    if not donor:
        return error_response("Donor not found", 404)

    data = request.get_json(silent=True) or {}
    donation_date, date_error = parse_date(
        data.get("donation_date") or date.today().isoformat(),
        "donation_date",
    )

    if date_error:
        return error_response(date_error, 400)

    donor.last_donation_date = donation_date
    donor.total_donations = (donor.total_donations or 0) + 1

    try:
        db.session.commit()
    except Exception:
        db.session.rollback()
        raise

    return jsonify(
        {
            "status": "success",
            "message": "Donation logged successfully",
            "donor": donor_payload(donor),
        }
    ), 200


@donor_bp.route("/<int:donor_id>", methods=["PUT"])
@jwt_required()
def update_donor(donor_id):
    donor = db.session.get(Donor, donor_id)
    user = current_user()

    if not donor:
        return error_response("Donor not found", 404)

    if not can_access_donor(donor, user):
        return error_response("You cannot update this Donor profile", 403)

    data = request.get_json(silent=True) or {}

    if "phone" in data:
        donor.phone = str(data["phone"]).strip()

    if "latitude" in data or "longitude" in data:
        try:
            latitude = float(data.get("latitude", donor.latitude))
            longitude = float(data.get("longitude", donor.longitude))
        except (TypeError, ValueError):
            return error_response("latitude and longitude must be numbers", 400)

        if not valid_coordinates(latitude, longitude):
            return error_response("latitude or longitude is outside the valid range", 400)

        donor.latitude = latitude
        donor.longitude = longitude

    if "opted_in_for_alerts" in data:
        donor.opted_in_for_alerts = bool(data["opted_in_for_alerts"])

    # Only Admin can directly correct a verified blood type.
    if "blood_type" in data:
        if user.role != "admin":
            return error_response(
                "Only an Admin can change a verified blood type",
                403,
            )

        blood_type = normalize_blood_type(data["blood_type"])
        if blood_type not in VALID_BLOOD_TYPES:
            return error_response("Invalid blood type", 400)
        donor.blood_type = blood_type

    try:
        db.session.commit()
    except Exception:
        db.session.rollback()
        raise

    return jsonify(
        {
            "status": "success",
            "message": "Donor updated successfully",
            "donor": donor_payload(donor),
        }
    ), 200


@donor_bp.route("/<int:donor_id>", methods=["DELETE"])
@role_required("admin")
def delete_donor(donor_id):
    donor = db.session.get(Donor, donor_id)

    if not donor:
        return error_response("Donor not found", 404)

    try:
        db.session.delete(donor)
        db.session.commit()
    except Exception:
        db.session.rollback()
        raise

    return jsonify(
        {
            "status": "success",
            "message": "Donor profile deleted successfully",
        }
    ), 200


@donor_bp.route("/<int:donor_id>/dashboard", methods=["GET"])
@jwt_required()
def donor_dashboard(donor_id):
    donor = db.session.get(Donor, donor_id)
    user = current_user()

    if not donor:
        return error_response("Donor not found", 404)

    if not can_access_donor(donor, user):
        return error_response("You cannot access this Donor dashboard", 403)

    return jsonify(
        {
            "status": "success",
            "dashboard": {
                "id": donor.id,
                "user_id": donor.user_id,
                "name": donor.name,
                "blood_type": donor.blood_type,
                "phone": donor.phone,
                "total_donations": donor.total_donations or 0,
                "estimated_lives_helped": (donor.total_donations or 0) * 3,
                "available_for_alerts": donor.opted_in_for_alerts,
                "last_donation_date": (
                    donor.last_donation_date.isoformat()
                    if donor.last_donation_date
                    else None
                ),
                "eligibility": donor_eligibility_payload(donor),
            },
        }
    ), 200
