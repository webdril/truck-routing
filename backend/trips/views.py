import os

from django.conf import settings
from rest_framework.decorators import api_view
from rest_framework.response import Response


@api_view(["GET"])
def health(request):
    return Response({
        "status": "ok",
        "version": os.environ.get("APP_VERSION") or "dev",
        "hereConfigured": bool(settings.HERE_API_KEY),
    })
