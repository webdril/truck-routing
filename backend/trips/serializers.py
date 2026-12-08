from datetime import datetime

from rest_framework import serializers

from providers.types import Place

from .services import INTERVALS, MAX_LOAD_LB, TripRequest, same_place

DEPARTURE_FORMATS = ("%Y-%m-%dT%H:%M", "%Y-%m-%dT%H:%M:%S")


class PlaceSerializer(serializers.Serializer):
    label = serializers.CharField(max_length=300)
    lat = serializers.FloatField(min_value=-90, max_value=90)
    lon = serializers.FloatField(min_value=-180, max_value=180)


class AnalyzeSerializer(serializers.Serializer):
    origin = PlaceSerializer()
    destination = PlaceSerializer()
    departure = serializers.CharField(help_text="Local time at the origin, YYYY-MM-DDTHH:MM, no offset")
    loadLb = serializers.FloatField(max_value=MAX_LOAD_LB, error_messages={
        "max_value": f"Cargo weight can be at most {MAX_LOAD_LB:,} lb.",
        "invalid": "Enter the cargo weight in pounds.",
        "required": "Enter the cargo weight in pounds.",
    })
    intervalMiles = serializers.ChoiceField(choices=INTERVALS, default=25)

    def validate_departure(self, value):
        for fmt in DEPARTURE_FORMATS:
            try:
                return datetime.strptime(value, fmt)
            except ValueError:
                pass
        raise serializers.ValidationError("Use the local time at the origin as YYYY-MM-DDTHH:MM, with no offset.")

    def validate_loadLb(self, value):
        if value <= 0:
            raise serializers.ValidationError("Cargo weight must be above 0 lb.")
        return value

    def validate(self, data):
        if same_place(Place(id="", **data["origin"]), Place(id="", **data["destination"])):
            raise serializers.ValidationError({"destination": "Origin and destination are the same place."})
        return data

    def to_request(self):
        d = self.validated_data
        return TripRequest(
            origin=Place(id="", **d["origin"]),
            destination=Place(id="", **d["destination"]),
            departure_local=d["departure"],
            load_lb=d["loadLb"],
            interval_miles=int(d["intervalMiles"]),
        )
