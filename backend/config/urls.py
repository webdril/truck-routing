from django.urls import path, re_path

from trips import views

urlpatterns = [
    path("api/health", views.health),
    path("api/places", views.places),
    path("api/trips/analyze", views.analyze),
    path("api/trips/heatmap", views.heatmap),
    re_path(r"^api/", views.not_found),
]
