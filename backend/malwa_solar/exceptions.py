from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import OperationalError
from django.db.models import ProtectedError
from rest_framework.exceptions import APIException, ValidationError as DRFValidationError
from rest_framework.views import exception_handler as drf_exception_handler


class ServiceTemporarilyUnavailable(APIException):
    status_code = 503
    default_detail = 'Database is temporarily unavailable. Please retry in a moment.'
    default_code = 'service_unavailable'


def custom_exception_handler(exc, context):
    """Translate Django's core ValidationError (raised by model.full_clean()/clean())
    into DRF's ValidationError so it returns a clean 400 instead of an unhandled 500.
    Also translates ProtectedError (on_delete=PROTECT, e.g. BUG-057) into a clean
    400 instead of an unhandled 500, so deleting a record with historical/financial
    children tells the user why instead of crashing.
    Hostinger MySQL max_connections_per_hour (1226) becomes JSON 503, not HTML 500.
    """
    if isinstance(exc, DjangoValidationError):
        if hasattr(exc, 'message_dict'):
            detail = exc.message_dict
        elif hasattr(exc, 'messages'):
            detail = exc.messages
        else:
            detail = str(exc)
        exc = DRFValidationError(detail)
    elif isinstance(exc, ProtectedError):
        count = len(exc.protected_objects) if hasattr(exc, 'protected_objects') else ''
        exc = DRFValidationError(
            f'Cannot delete: {count} related record(s) depend on this and must be removed first.'
            if count else 'Cannot delete: related records depend on this.'
        )
    elif isinstance(exc, OperationalError):
        msg = ' '.join(str(part) for part in getattr(exc, 'args', ())).lower()
        if 'max_connections_per_hour' in msg or '1226' in msg:
            exc = ServiceTemporarilyUnavailable()

    return drf_exception_handler(exc, context)
