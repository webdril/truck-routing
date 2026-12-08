import os
import re

from django.conf import settings
from django.utils import timezone
from rest_framework.decorators import api_view, throttle_classes
from rest_framework.exceptions import NotFound
from rest_framework.response import Response

from . import services
from .serializers import AnalyzeSerializer
from .services import InputError
from .throttles import AnalyzeBurstThrottle, AnalyzeDailyThrottle, HeatmapThrottle, PlacesThrottle


@api_view(["GET"])
@throttle_classes([])
def health(request):
    return Response({
        "status": "ok",
        "version": os.environ.get("APP_VERSION") or "dev",
        "hereConfigured": bool(settings.HERE_API_KEY),
    })


@api_view(["GET"])
@throttle_classes([PlacesThrottle])
def places(request):
    q = " ".join(request.query_params.get("q", "").split())
    if not 2 <= len(q) <= 120:
        raise InputError("invalid_input", "Type between 2 and 120 characters.", "q")
    return Response({"results": services.suggest_places(q)})


@api_view(["POST"])
@throttle_classes([AnalyzeBurstThrottle, AnalyzeDailyThrottle])
def analyze(request):
    serializer = AnalyzeSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    return Response(services.analyze(serializer.to_request(), now=timezone.now()))


@api_view(["POST"])
@throttle_classes([HeatmapThrottle])
def heatmap(request):
    analysis_id = request.data.get("analysisId") if isinstance(request.data, dict) else None
    if not isinstance(analysis_id, str) or not re.fullmatch(r"[0-9a-f]{32}", analysis_id):
        raise InputError("invalid_input", "analysisId must be the ID returned by the analysis.", "analysisId")
    return Response(services.heatmap(analysis_id))


@api_view(["GET", "POST", "PUT", "PATCH", "DELETE"])
@throttle_classes([])
def not_found(request, *args, **kwargs):
    raise NotFound("No such API endpoint.")
