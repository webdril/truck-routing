import json
import pathlib

import pytest

from domain.sampling import (
    M_PER_MILE,
    checkpoint_positions,
    decode_polyline,
    place_checkpoints,
    represented_miles,
)

FIXTURES = pathlib.Path(__file__).parents[1] / "fixtures"


def test_example_from_guide():
    positions = checkpoint_positions(60, 25)
    assert positions == [0, 25, 50, 60]
    assert represented_miles(positions) == [12.5, 25, 17.5, 5]


def test_exact_multiple_does_not_duplicate_destination():
    assert checkpoint_positions(50, 25) == [0, 25, 50]


@pytest.mark.parametrize("total,interval", [(60, 25), (185.37, 10), (2016.8, 50), (0.4, 25), (99.999999, 25)])
def test_represented_miles_sum_to_route_distance(total, interval):
    assert sum(represented_miles(checkpoint_positions(total, interval))) == pytest.approx(total, abs=1e-9)


def test_trip_shorter_than_interval():
    positions = checkpoint_positions(7.5, 25)
    assert positions == [0, 7.5]
    assert represented_miles(positions) == [3.75, 3.75]


def test_floating_point_noise_does_not_create_a_sliver_checkpoint():
    assert checkpoint_positions(50.0000000001, 25) == [0, 25, 50.0000000001]


def test_rejects_bad_inputs():
    with pytest.raises(ValueError):
        checkpoint_positions(0, 25)
    with pytest.raises(ValueError):
        checkpoint_positions(10, 0)


def test_decode_reference_polyline():
    # Example from github.com/heremaps/flexible-polyline
    assert decode_polyline("BFoz5xJ67i1B1B7PzIhaxL7Y") == [
        (50.10228, 8.69821), (50.10201, 8.69567), (50.10063, 8.6915), (50.09878, 8.68752)]


def test_place_checkpoints_scales_to_provider_distance():
    # Straight line along the equator: 1 degree of longitude is about 69.17 miles by haversine.
    line = [(0.0, 0.0), (0.0, 0.5), (0.0, 1.0)]
    provider_m = 70 * M_PER_MILE  # provider says 70 mi; geometry says about 69.17
    cps = place_checkpoints(line, provider_m, interval_miles=25)
    assert [round(c.miles, 6) for c in cps] == [0, 25, 50, 70]
    assert sum(c.represented_miles for c in cps) == pytest.approx(70)
    assert cps[0].lat == 0 and cps[0].lon == 0
    assert cps[-1].lon == pytest.approx(1.0)
    assert cps[1].lon == pytest.approx(25 / 70)  # position scaled along the line, not raw geometry


def test_place_checkpoints_on_real_route():
    route = json.loads((FIXTURES / "here_truck_chi_indy_alt6.json").read_text())["routes"][0]
    section = route["sections"][0]
    line = decode_polyline(section["polyline"])
    cps = place_checkpoints(line, section["summary"]["length"], interval_miles=25)
    total = section["summary"]["length"] / M_PER_MILE
    assert len(cps) == int(total // 25) + 2
    assert sum(c.represented_miles for c in cps) == pytest.approx(total)
    assert (cps[0].lat, cps[0].lon) == line[0]
    assert (cps[-1].lat, cps[-1].lon) == pytest.approx(line[-1])


def test_simplify_keeps_ends_and_corners_and_drops_collinear_points():
    from domain.sampling import simplify_indices
    straight = [(40.0, -90.0 + i * 0.001) for i in range(101)]
    corner = straight + [(40.0 + i * 0.001, -89.9) for i in range(1, 51)]
    out = [corner[i] for i in simplify_indices(corner, tolerance_deg=0.0001)]
    assert out == [(40.0, -90.0), (40.0, -89.9), corner[-1]]


def test_simplify_keeps_bends_bigger_than_tolerance():
    from domain.sampling import simplify_indices
    line = [(40.0, -90.0), (40.001, -89.99), (40.0, -89.98)]
    assert simplify_indices(line, tolerance_deg=0.0005) == [0, 1, 2]
    assert simplify_indices(line, tolerance_deg=0.002) == [0, 2]
