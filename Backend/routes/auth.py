import os
import re
from functools import wraps

from flask import Blueprint, jsonify, request
from flask_jwt_extended import (
    create_access_token,
    create_refresh_token,
    get_jwt_identity,
    jwt_required,
    verify_jwt_in_request,
)

from database.database import db
from database.models import Hospital, User


auth_bp = Blueprint(
    "auth",
    __name__,
    url_prefix="/api/auth",
)

ALLOWED_PUBLIC_ROLES = {"donor"}
ALLOWED_ADMIN_CREATED_ROLES = {"donor", "admin"}
EMAIL_PATTERN = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


def error_response(message, status_code, **extra):
    payload = {
        "status": "error",
        "message": message,
    }
    payload.update(extra)
    return jsonify(payload), status_code


def normalize_email(value):
    return str(value or "").strip().lower()


def validate_new_user(data, allowed_roles):
    if not isinstance(data, dict):
        return "Request body must be valid JSON"

    name = str(data.get("name") or "").strip()
    email = normalize_email(data.get("email"))
    password = str(data.get("password") or "")
    role = str(data.get("role") or "donor").strip().lower()

    if len(name) < 2 or len(name) > 100:
        return "name must contain between 2 and 100 characters"

    if not EMAIL_PATTERN.match(email) or len(email) > 120:
        return "A valid email address is required"

    if len(password) < 8 or len(password) > 128:
        return "password must contain between 8 and 128 characters"

    if role not in allowed_roles:
        return "This account role cannot be created through this endpoint"

    return None


def get_hospital_profile(user):
    if not user or user.role != "hospital":
        return None
    return Hospital.query.filter_by(user_id=user.id).first()


def user_payload(user):
    payload = user.to_dict()
    hospital = get_hospital_profile(user)

    if hospital:
        payload.update({
            "hospital_id": hospital.id,
            "facility_name": hospital.facility_name,
            "verification_status": hospital.verification_status,
        })

    return payload


def user_token_claims(user):
    claims = {
        "role": user.role,
        "email": user.email,
        "name": user.name,
    }
    hospital = get_hospital_profile(user)

    if hospital:
        claims.update({
            "hospital_id": hospital.id,
            "verification_status": hospital.verification_status,
        })

    return claims


def hospital_login_error(user):
    """Return a login error for non-approved Hospitals, otherwise None."""
    if user.role != "hospital":
        return None

    hospital = get_hospital_profile(user)

    if not hospital:
        return error_response(
            "Hospital profile was not found; contact BloodBridge support",
            403,
            verification_status="missing",
        )

    if hospital.verification_status == "pending":
        return error_response(
            "Hospital verification is still pending",
            403,
            verification_status="pending",
        )

    if hospital.verification_status == "rejected":
        return error_response(
            "Hospital access request was rejected",
            403,
            verification_status="rejected",
            rejection_reason=hospital.rejection_reason,
        )

    if hospital.verification_status != "approved":
        return error_response(
            "Hospital account is not approved",
            403,
            verification_status=hospital.verification_status,
        )

    return None


def create_login_tokens(user):
    claims = user_token_claims(user)
    identity = str(user.id)

    return {
        "access_token": create_access_token(
            identity=identity,
            additional_claims=claims,
        ),
        "refresh_token": create_refresh_token(
            identity=identity,
            additional_claims=claims,
        ),
        "token_type": "Bearer",
    }


def current_user():
    identity = get_jwt_identity()

    try:
        user_id = int(identity)
    except (TypeError, ValueError):
        return None

    return db.session.get(User, user_id)


def role_required(*allowed_roles):
    """Protect a route and require one of the supplied database roles."""
    allowed = {role.lower() for role in allowed_roles}

    def decorator(view_function):
        @wraps(view_function)
        def protected_view(*args, **kwargs):
            verify_jwt_in_request()
            user = current_user()

            if not user:
                return error_response("Authenticated user was not found", 401)

            if user.role not in allowed:
                return error_response(
                    "You do not have permission to perform this action",
                    403,
                    required_roles=sorted(allowed),
                    current_role=user.role,
                )

            # A Hospital JWT must stop working immediately if the facility is
            # pending, rejected, or no longer approved.
            hospital_error = hospital_login_error(user)
            if hospital_error:
                return hospital_error

            return view_function(*args, **kwargs)

        return protected_view

    return decorator


def create_user_record(data):
    user = User(
        name=str(data["name"]).strip(),
        email=normalize_email(data["email"]),
        role=str(data.get("role") or "donor").strip().lower(),
    )
    user.set_password(str(data["password"]))
    db.session.add(user)
    db.session.commit()
    return user


@auth_bp.route("/register", methods=["POST"])
def register():
    """Public registration. Only Donor accounts are allowed here."""
    data = request.get_json(silent=True) or {}
    data["role"] = str(data.get("role") or "donor").strip().lower()

    validation_error = validate_new_user(data, ALLOWED_PUBLIC_ROLES)
    if validation_error:
        return error_response(validation_error, 400)

    email = normalize_email(data["email"])

    if User.query.filter_by(email=email).first():
        return error_response("Email already exists", 409)

    try:
        user = create_user_record(data)
    except Exception:
        db.session.rollback()
        raise

    return jsonify(
        {
            "status": "success",
            "message": "Donor account created successfully",
            "user": user_payload(user),
        }
    ), 201


@auth_bp.route("/login", methods=["POST"])
def login():
    data = request.get_json(silent=True) or {}
    email = normalize_email(data.get("email"))
    password = str(data.get("password") or "")
    expected_role = str(data.get("role") or "").strip().lower()

    if not email or not password:
        return error_response("email and password are required", 400)

    user = User.query.filter_by(email=email).first()

    if not user or not user.check_password(password):
        return error_response("Invalid email or password", 401)

    if expected_role and user.role != expected_role:
        return error_response(
            "This account belongs to a different portal",
            403,
            account_role=user.role,
        )

    hospital_error = hospital_login_error(user)
    if hospital_error:
        return hospital_error

    tokens = create_login_tokens(user)

    return jsonify(
        {
            "status": "success",
            "message": "Login successful",
            **tokens,
            "user": user_payload(user),
        }
    ), 200


@auth_bp.route("/me", methods=["GET"])
@jwt_required()
def get_authenticated_user():
    user = current_user()

    if not user:
        return error_response("Authenticated user was not found", 404)

    hospital_error = hospital_login_error(user)
    if hospital_error:
        return hospital_error

    return jsonify(
        {
            "status": "success",
            "user": user_payload(user),
        }
    ), 200


@auth_bp.route("/refresh", methods=["POST"])
@jwt_required(refresh=True)
def refresh_access_token():
    user = current_user()

    if not user:
        return error_response("Authenticated user was not found", 404)

    hospital_error = hospital_login_error(user)
    if hospital_error:
        return hospital_error

    access_token = create_access_token(
        identity=str(user.id),
        additional_claims=user_token_claims(user),
    )

    return jsonify(
        {
            "status": "success",
            "access_token": access_token,
            "token_type": "Bearer",
        }
    ), 200


@auth_bp.route("/admin/users", methods=["POST"])
@role_required("admin")
def admin_create_user():
    """Allow a signed-in Admin to create Donor or Admin accounts."""
    data = request.get_json(silent=True) or {}
    data["role"] = str(data.get("role") or "donor").strip().lower()

    validation_error = validate_new_user(data, ALLOWED_ADMIN_CREATED_ROLES)
    if validation_error:
        return error_response(validation_error, 400)

    email = normalize_email(data["email"])

    if User.query.filter_by(email=email).first():
        return error_response("Email already exists", 409)

    try:
        user = create_user_record(data)
    except Exception:
        db.session.rollback()
        raise

    return jsonify(
        {
            "status": "success",
            "message": f"{user.role.title()} account created successfully",
            "user": user_payload(user),
        }
    ), 201


@auth_bp.route("/bootstrap-admin", methods=["POST"])
def bootstrap_first_admin():
    """
    Create the first Admin only.

    This endpoint works only when:
    - no Admin currently exists, and
    - X-Bootstrap-Key matches ADMIN_BOOTSTRAP_KEY from .env.
    """
    configured_key = os.getenv("ADMIN_BOOTSTRAP_KEY", "")
    supplied_key = request.headers.get("X-Bootstrap-Key", "")

    if not configured_key:
        return error_response(
            "Admin bootstrap is not configured",
            503,
        )

    if not supplied_key or supplied_key != configured_key:
        return error_response("Invalid bootstrap key", 403)

    if User.query.filter_by(role="admin").first():
        return error_response(
            "An Admin account already exists; use the Admin Portal to create another Admin",
            409,
        )

    data = request.get_json(silent=True) or {}
    data["role"] = "admin"

    validation_error = validate_new_user(data, {"admin"})
    if validation_error:
        return error_response(validation_error, 400)

    email = normalize_email(data["email"])

    if User.query.filter_by(email=email).first():
        return error_response("Email already exists", 409)

    try:
        user = create_user_record(data)
    except Exception:
        db.session.rollback()
        raise

    return jsonify(
        {
            "status": "success",
            "message": "First Administrator created successfully",
            "user": user_payload(user),
        }
    ), 201
