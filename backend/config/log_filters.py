"""Keeps the HERE key out of every log line, including tracebacks and URLs in error messages."""

import logging
import re

from django.conf import settings

REDACTED = "[redacted]"
_KEY_PARAM = re.compile(r"(?i)(api_?key=)[^&\s'\"]+")


def redact(text):
    key = getattr(settings, "HERE_API_KEY", "")
    if key:
        text = text.replace(key, REDACTED)
    return _KEY_PARAM.sub(rf"\1{REDACTED}", text)


class RedactSecrets(logging.Filter):
    def filter(self, record):
        record.msg = redact(record.getMessage())
        record.args = None
        if record.exc_info and not record.exc_text:
            record.exc_text = logging.Formatter().formatException(record.exc_info)
        if record.exc_text:
            record.exc_text = redact(record.exc_text)
        if record.stack_info:
            record.stack_info = redact(record.stack_info)
        return True
