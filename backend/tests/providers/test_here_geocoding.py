import providers.http
from conftest import TEST_KEY
from providers.geocoding import HereGeocoding


def test_suggestions_keep_only_items_with_a_position(net):
    places = HereGeocoding(TEST_KEY, providers.http.shared_client()).suggest("Chic")
    # The fixture's last item, a categoryQuery with no position, was added by hand to test this.
    assert len(places) == 5
    assert places[0].label == "Chicago, IL, United States"
    assert (round(places[0].lat, 2), round(places[0].lon, 2)) == (41.88, -87.63)
    q = net.here.queries[0]
    assert q["in"] == "countryCode:USA" and q["at"] and q["q"] == "Chic"
