"""One error shape for every API response: {code, message, field?}."""

import logging

from rest_framework import exceptions
from rest_framework.response import Response

from providers.errors import ProviderError

from .services import InputError

log = logging.getLogger(__name__)


def body(code, message, field=None):
    out = {"code": code, "message": message}
    if field:
        out["field"] = field
    return out


def _first_error(detail, path=()):
    """(field path, message) of the first validation error, e.g. ("origin.lat", "...")."""
    if isinstance(detail, dict):
        for key, value in detail.items():
            sub = () if key in ("non_field_errors", "__all__") else (key,)
            return _first_error(value, path + sub)
    if isinstance(detail, list) and detail:
        return _first_error(detail[0], path)
    return ".".join(path) or None, str(detail)


def handler(exc, context):
    if isinstance(exc, InputError):
        return Response(body(exc.code, exc.message, exc.field), status=exc.status)
    if isinstance(exc, ProviderError):
        return Response(body(exc.code, exc.message), status=exc.status)
    if isinstance(exc, exceptions.ValidationError):
        field, message = _first_error(exc.detail)
        if message == "This field is required.":
            message = f"{field or 'A field'} is required."
        return Response(body("invalid_input", message, field), status=400)
    if isinstance(exc, exceptions.Throttled):
        wait = int(exc.wait or 60)
        return Response(body("rate_limited", f"Too many requests. Try again in {wait} seconds."),
                        status=429, headers={"Retry-After": str(wait)})
    if isinstance(exc, exceptions.APIException):
        return Response(body(exc.default_code, str(exc.detail)), status=exc.status_code)
    log.exception("unhandled error in %s", context.get("view").__class__.__name__)
    return Response(body("internal_error", "Something went wrong on our side. Try again."), status=500)
