import os
from datetime import timedelta

from dotenv import load_dotenv
from flask import Flask, jsonify
from flask_cors import CORS
from flask_jwt_extended import JWTManager
from sqlalchemy import text
from werkzeug.exceptions import HTTPException

from database.database import db
from database.models import (
    BloodBank,
    DemandHistory,
    Donor,
    DonorAlert,
    DonorResponse,
    EmergencyRequest,
    Hospital,
    Prediction,
    Stock,
    User,
)
from routes.auth import auth_bp
from routes.blood_banks import (
    blood_bank_bp,
    get_nearby_blood_banks,
    register_blood_bank,
    update_stock,
)
from routes.dashboard import dashboard_bp
from routes.donor_alerts import donor_alert_bp
from routes.donors import donor_bp
from routes.emergency_requests import (
    broadcast_request_to_donors,
    create_emergency_request,
    emergency_request_bp,
    get_request_status,
    match_request_to_bank,
)
from routes.hospitals import hospital_bp
from routes.matching import matching_bp
from routes.predictions import prediction_bp


# -----------------------------------------------------------------------------
# Environment and application configuration
# -----------------------------------------------------------------------------

BASE_DIR = os.path.abspath(os.path.dirname(__file__))
load_dotenv(os.path.join(BASE_DIR, ".env"))

app = Flask(__name__)


def env_bool(name, default=False):
    """Read a true/false environment variable safely."""
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def configured_origins():
    """Return the list of browser origins allowed to call the API."""
    default_origins = (
        "http://127.0.0.1:4173,"
        "http://localhost:4173,"
        "http://127.0.0.1:5500,"
        "http://localhost:5500"
    )
    origins = os.getenv("FRONTEND_ORIGINS", default_origins)
    return [origin.strip() for origin in origins.split(",") if origin.strip()]


DEFAULT_DATABASE_PATH = os.path.join(BASE_DIR, "bloodbridge.db").replace("\\", "/")
DEFAULT_DATABASE_URI = f"sqlite:///{DEFAULT_DATABASE_PATH}"
DEV_SECRET = "bloodbridge-local-development-secret-change-me"

app.config.update(
    SQLALCHEMY_DATABASE_URI=os.getenv("DATABASE_URL", DEFAULT_DATABASE_URI),
    SQLALCHEMY_TRACK_MODIFICATIONS=False,
    JWT_SECRET_KEY=os.getenv("JWT_SECRET_KEY", DEV_SECRET),
    JWT_ACCESS_TOKEN_EXPIRES=timedelta(
        hours=int(os.getenv("JWT_ACCESS_TOKEN_HOURS", "8"))
    ),
    JSON_SORT_KEYS=False,
    MAX_CONTENT_LENGTH=int(os.getenv("MAX_CONTENT_LENGTH", str(5 * 1024 * 1024))),
)

if app.config["JWT_SECRET_KEY"] == DEV_SECRET:
    app.logger.warning(
        "JWT_SECRET_KEY is using the local-development fallback. "
        "Create a .env file before deployment."
    )

CORS(
    app,
    resources={
        r"/api/*": {
            "origins": configured_origins(),
            "methods": ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
            "allow_headers": ["Content-Type", "Authorization"],
            "expose_headers": ["Content-Type"],
            "supports_credentials": False,
        }
    },
)

jwt = JWTManager(app)
db.init_app(app)


# -----------------------------------------------------------------------------
# Blueprints
# -----------------------------------------------------------------------------

app.register_blueprint(auth_bp)
app.register_blueprint(donor_bp)
app.register_blueprint(hospital_bp)
app.register_blueprint(blood_bank_bp)
app.register_blueprint(matching_bp)
app.register_blueprint(emergency_request_bp)
app.register_blueprint(dashboard_bp, url_prefix="/api/dashboard")
app.register_blueprint(donor_alert_bp)
app.register_blueprint(prediction_bp)


# -----------------------------------------------------------------------------
# Database initialization and small SQLite compatibility migrations
# -----------------------------------------------------------------------------


def add_column_if_missing(connection, table_name, column_name, column_sql):
    columns = connection.execute(
        text(f"PRAGMA table_info({table_name})")
    ).fetchall()
    existing_columns = {column[1] for column in columns}

    if column_name not in existing_columns:
        connection.execute(
            text(f"ALTER TABLE {table_name} ADD COLUMN {column_sql}")
        )


def initialize_database():
    db.create_all()

    # These lightweight migrations support existing copies of bloodbridge.db.
    # A production deployment should use Flask-Migrate/Alembic instead.
    if not app.config["SQLALCHEMY_DATABASE_URI"].startswith("sqlite"):
        return

    with db.engine.begin() as connection:
        add_column_if_missing(
            connection,
            "emergency_requests",
            "requester_name",
            "requester_name VARCHAR(100)",
        )
        add_column_if_missing(
            connection,
            "emergency_requests",
            "requester_phone",
            "requester_phone VARCHAR(20)",
        )
        add_column_if_missing(
            connection,
            "emergency_requests",
            "raw_text",
            "raw_text TEXT",
        )
        add_column_if_missing(
            connection,
            "emergency_requests",
            "matched_bank_id",
            "matched_bank_id INTEGER",
        )
        add_column_if_missing(
            connection,
            "emergency_requests",
            "matched_donor_id",
            "matched_donor_id INTEGER",
        )


with app.app_context():
    initialize_database()


# -----------------------------------------------------------------------------
# Health and API information
# -----------------------------------------------------------------------------


@app.route("/api/health", methods=["GET"])
def health_check():
    try:
        db.session.execute(text("SELECT 1"))
        database_status = "connected"
    except Exception:
        app.logger.exception("Database health check failed")
        database_status = "error"

    http_status = 200 if database_status == "connected" else 503

    return jsonify(
        {
            "status": "success" if http_status == 200 else "error",
            "message": "BloodBridge backend is running!",
            "database": database_status,
            "api_version": "1.0",
        }
    ), http_status


@app.route("/api", methods=["GET"])
def api_information():
    return jsonify(
        {
            "status": "success",
            "name": "BloodBridge API",
            "version": "1.0",
            "health_url": "/api/health",
        }
    )


# -----------------------------------------------------------------------------
# Existing PRD-compatible route aliases
# -----------------------------------------------------------------------------

app.add_url_rule(
    "/api/blood_banks/register",
    "prd_register_blood_bank",
    register_blood_bank,
    methods=["POST"],
)
app.add_url_rule(
    "/api/blood_banks/<int:blood_bank_id>/stock",
    "prd_update_stock",
    update_stock,
    methods=["POST"],
)
app.add_url_rule(
    "/api/blood_banks/nearby",
    "prd_nearby_blood_banks",
    get_nearby_blood_banks,
    methods=["GET"],
)
app.add_url_rule(
    "/api/requests/create",
    "prd_create_request",
    create_emergency_request,
    methods=["POST"],
)
app.add_url_rule(
    "/api/requests/<int:request_id>/status",
    "prd_request_status",
    get_request_status,
    methods=["GET"],
)
app.add_url_rule(
    "/api/requests/<int:request_id>/match",
    "prd_match_request",
    match_request_to_bank,
    methods=["POST"],
)
app.add_url_rule(
    "/api/requests/<int:request_id>/broadcast",
    "prd_broadcast_request",
    broadcast_request_to_donors,
    methods=["POST"],
)


# -----------------------------------------------------------------------------
# JWT error responses
# -----------------------------------------------------------------------------


@jwt.unauthorized_loader
def missing_token(message):
    return jsonify(
        {
            "status": "error",
            "message": "Authentication token is required",
            "details": message,
        }
    ), 401


@jwt.invalid_token_loader
def invalid_token(message):
    return jsonify(
        {
            "status": "error",
            "message": "Authentication token is invalid",
            "details": message,
        }
    ), 422


@jwt.expired_token_loader
def expired_token(jwt_header, jwt_payload):
    return jsonify(
        {
            "status": "error",
            "message": "Authentication token has expired",
        }
    ), 401


# -----------------------------------------------------------------------------
# JSON error handling and basic response security headers
# -----------------------------------------------------------------------------


@app.errorhandler(HTTPException)
def handle_http_exception(error):
    return jsonify(
        {
            "status": "error",
            "message": error.description,
            "code": error.code,
        }
    ), error.code


@app.errorhandler(Exception)
def handle_unexpected_exception(error):
    db.session.rollback()
    app.logger.exception("Unhandled API error: %s", error)
    return jsonify(
        {
            "status": "error",
            "message": "An unexpected server error occurred",
        }
    ), 500


@app.after_request
def add_security_headers(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cache-Control"] = "no-store"
    return response


# -----------------------------------------------------------------------------
# Local development server
# -----------------------------------------------------------------------------


if __name__ == "__main__":
    debug_mode = env_bool("FLASK_DEBUG", False)
    host = os.getenv("HOST", "127.0.0.1")
    port = int(os.getenv("PORT", "5000"))

    app.run(
        host=host,
        port=port,
        debug=debug_mode,
        use_reloader=debug_mode,
    )
