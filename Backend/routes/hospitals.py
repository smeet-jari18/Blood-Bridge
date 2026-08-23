import re
from datetime import datetime

from flask import Blueprint, jsonify, request
from flask_jwt_extended import jwt_required

from database.database import db
from database.models import Hospital, User
from routes.auth import current_user, role_required


hospital_bp = Blueprint(
    "hospitals",
    __name__,
    url_prefix="/api/hospitals",
)

EMAIL_PATTERN = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
VALID_STATUSES = {"pending", "approved", "rejected"}


def error_response(message, status_code, **extra):
    payload = {
        "status": "error",
        "message": message,
    }
    payload.update(extra)
    return jsonify(payload), status_code


def normalize_email(value):
    return str(value or "").strip().lower()


def normalize_license(value):
    return " ".join(str(value or "").strip().upper().split())


def parse_optional_coordinate(value, field_name, minimum, maximum):
    if value in (None, ""):
        return None, None

    try:
        coordinate = float(value)
    except (TypeError, ValueError):
        return None, f"{field_name} must be a number"

    if coordinate < minimum or coordinate > maximum:
        return None, f"{field_name} is outside the valid range"

    return coordinate, None


def validate_access_request(data):
    if not isinstance(data, dict):
        return "Request body must be valid JSON"

    required_fields = {
        "facility_name": 2,
        "license_number": 3,
        "authorized_contact": 2,
        "phone": 7,
        "address": 5,
        "email": 5,
        "password": 8,
    }

    for field, minimum_length in required_fields.items():
        value = str(data.get(field) or "").strip()
        if len(value) < minimum_length:
            return f"{field} is required and must contain at least {minimum_length} characters"

    email = normalize_email(data.get("email"))
    if not EMAIL_PATTERN.match(email) or len(email) > 120:
        return "A valid institutional email address is required"

    if len(str(data.get("password") or "")) > 128:
        return "password must not exceed 128 characters"

    return None


def can_access_hospital(hospital, user):
    if not user:
        return False
    return user.role == "admin" or hospital.user_id == user.id


def hospital_response_payload(hospital):
    payload = hospital.to_dict()
    payload["account_role"] = hospital.user.role if hospital.user else None
    payload["can_login"] = hospital.verification_status == "approved"
    payload["verifier_name"] = (
        hospital.verifier.name
        if hospital.verifier
        else None
    )
    return payload


@hospital_bp.route("/request-access", methods=["POST"])
def request_hospital_access():
    """Public Hospital application. Creates a pending account only."""
    data = request.get_json(silent=True) or {}
    validation_error = validate_access_request(data)

    if validation_error:
        return error_response(validation_error, 400)

    email = normalize_email(data["email"])
    license_number = normalize_license(data["license_number"])

    if User.query.filter_by(email=email).first():
        return error_response("Email already exists", 409)

    if Hospital.query.filter_by(license_number=license_number).first():
        return error_response("Hospital licence number already exists", 409)

    latitude, latitude_error = parse_optional_coordinate(
        data.get("latitude"),
        "latitude",
        -90,
        90,
    )
    if latitude_error:
        return error_response(latitude_error, 400)

    longitude, longitude_error = parse_optional_coordinate(
        data.get("longitude"),
        "longitude",
        -180,
        180,
    )
    if longitude_error:
        return error_response(longitude_error, 400)

    user = User(
        name=str(data["facility_name"]).strip(),
        email=email,
        role="hospital",
    )
    user.set_password(str(data["password"]))

    try:
        db.session.add(user)
        db.session.flush()

        hospital = Hospital(
            user_id=user.id,
            facility_name=str(data["facility_name"]).strip(),
            license_number=license_number,
            authorized_contact=str(data["authorized_contact"]).strip(),
            phone=str(data["phone"]).strip(),
            address=str(data["address"]).strip(),
            latitude=latitude,
            longitude=longitude,
            verification_status="pending",
        )

        db.session.add(hospital)
        db.session.commit()
    except Exception:
        db.session.rollback()
        raise

    return jsonify(
        {
            "status": "success",
            "message": "Hospital access request submitted for Admin verification",
            "hospital": hospital_response_payload(hospital),
        }
    ), 201


@hospital_bp.route("/me", methods=["GET"])
@jwt_required()
def get_my_hospital_profile():
    user = current_user()

    if not user:
        return error_response("Authenticated user was not found", 401)

    if user.role != "hospital":
        return error_response("This endpoint belongs to the Hospital Portal", 403)

    hospital = Hospital.query.filter_by(user_id=user.id).first()
    if not hospital:
        return error_response("Hospital profile was not found", 404)

    return jsonify(
        {
            "status": "success",
            "hospital": hospital_response_payload(hospital),
        }
    ), 200


@hospital_bp.route("", methods=["GET"])
@role_required("admin")
def list_hospitals():
    status_filter = str(request.args.get("status") or "").strip().lower()
    query = Hospital.query

    if status_filter:
        if status_filter not in VALID_STATUSES:
            return error_response(
                "Invalid verification status",
                400,
                allowed_statuses=sorted(VALID_STATUSES),
            )
        query = query.filter_by(verification_status=status_filter)

    hospitals = query.order_by(Hospital.created_at.desc()).all()

    return jsonify(
        {
            "status": "success",
            "count": len(hospitals),
            "hospitals": [
                hospital_response_payload(hospital)
                for hospital in hospitals
            ],
        }
    ), 200


@hospital_bp.route("/pending", methods=["GET"])
@role_required("admin")
def list_pending_hospitals():
    hospitals = Hospital.query.filter_by(
        verification_status="pending"
    ).order_by(Hospital.created_at.asc()).all()

    return jsonify(
        {
            "status": "success",
            "count": len(hospitals),
            "hospitals": [
                hospital_response_payload(hospital)
                for hospital in hospitals
            ],
        }
    ), 200


@hospital_bp.route("/<int:hospital_id>", methods=["GET"])
@jwt_required()
def get_hospital(hospital_id):
    user = current_user()
    hospital = db.session.get(Hospital, hospital_id)

    if not hospital:
        return error_response("Hospital was not found", 404)

    if not can_access_hospital(hospital, user):
        return error_response("You cannot access this Hospital profile", 403)

    return jsonify(
        {
            "status": "success",
            "hospital": hospital_response_payload(hospital),
        }
    ), 200


@hospital_bp.route("/<int:hospital_id>/approve", methods=["POST"])
@role_required("admin")
def approve_hospital(hospital_id):
    admin = current_user()
    hospital = db.session.get(Hospital, hospital_id)

    if not hospital:
        return error_response("Hospital was not found", 404)

    if hospital.verification_status == "approved":
        return error_response("Hospital is already approved", 409)

    hospital.verification_status = "approved"
    hospital.verified_by = admin.id
    hospital.verified_at = datetime.utcnow()
    hospital.rejection_reason = None
    hospital.updated_at = datetime.utcnow()

    try:
        db.session.commit()
    except Exception:
        db.session.rollback()
        raise

    return jsonify(
        {
            "status": "success",
            "message": "Hospital approved successfully; login access is now active",
            "hospital": hospital_response_payload(hospital),
        }
    ), 200


@hospital_bp.route("/<int:hospital_id>/reject", methods=["POST"])
@role_required("admin")
def reject_hospital(hospital_id):
    admin = current_user()
    hospital = db.session.get(Hospital, hospital_id)

    if not hospital:
        return error_response("Hospital was not found", 404)

    data = request.get_json(silent=True) or {}
    reason = str(data.get("reason") or "").strip()

    if len(reason) < 5:
        return error_response(
            "A rejection reason of at least 5 characters is required",
            400,
        )

    hospital.verification_status = "rejected"
    hospital.verified_by = admin.id
    hospital.verified_at = datetime.utcnow()
    hospital.rejection_reason = reason[:255]
    hospital.updated_at = datetime.utcnow()

    try:
        db.session.commit()
    except Exception:
        db.session.rollback()
        raise

    return jsonify(
        {
            "status": "success",
            "message": "Hospital access request rejected",
            "hospital": hospital_response_payload(hospital),
        }
    ), 200


@hospital_bp.route("/<int:hospital_id>", methods=["PUT"])
@jwt_required()
def update_hospital(hospital_id):
    user = current_user()
    hospital = db.session.get(Hospital, hospital_id)

    if not hospital:
        return error_response("Hospital was not found", 404)

    if not can_access_hospital(hospital, user):
        return error_response("You cannot update this Hospital profile", 403)

    data = request.get_json(silent=True) or {}

    editable_fields = {
        "authorized_contact": "authorized_contact",
        "phone": "phone",
        "address": "address",
    }

    for request_field, model_field in editable_fields.items():
        if request_field in data:
            value = str(data[request_field] or "").strip()
            if not value:
                return error_response(f"{request_field} cannot be empty", 400)
            setattr(hospital, model_field, value)

    if "latitude" in data:
        latitude, coordinate_error = parse_optional_coordinate(
            data.get("latitude"), "latitude", -90, 90
        )
        if coordinate_error:
            return error_response(coordinate_error, 400)
        hospital.latitude = latitude

    if "longitude" in data:
        longitude, coordinate_error = parse_optional_coordinate(
            data.get("longitude"), "longitude", -180, 180
        )
        if coordinate_error:
            return error_response(coordinate_error, 400)
        hospital.longitude = longitude

    # Only Admin may change the public facility name.
    if "facility_name" in data:
        if user.role != "admin":
            return error_response(
                "Only an Admin can change a verified facility name",
                403,
            )
        facility_name = str(data["facility_name"] or "").strip()
        if len(facility_name) < 2:
            return error_response("facility_name is too short", 400)
        hospital.facility_name = facility_name
        hospital.user.name = facility_name

    hospital.updated_at = datetime.utcnow()

    try:
        db.session.commit()
    except Exception:
        db.session.rollback()
        raise

    return jsonify(
        {
            "status": "success",
            "message": "Hospital profile updated successfully",
            "hospital": hospital_response_payload(hospital),
        }
    ), 200
