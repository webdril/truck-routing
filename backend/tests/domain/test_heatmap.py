import pytest

from domain.heatmap import band_grid, miles_between, thin

CHI_INDY = [(41.88, -87.63), (41.0, -87.2), (39.77, -86.16)]
CHI_LA = [(41.88, -87.63), (41.1, -100.8), (39.7, -105.0), (36.1, -115.2), (34.05, -118.24)]


def min_to_line(p, line):
    # Distance to the densified line, good to about a mile.
    dense = []
    for a, b in zip(line, line[1:]):
        n = max(1, int(miles_between(a, b)))
        dense += [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(n + 1)]
    return min(miles_between(p, q) for q in dense)


def test_miles_between_known_distance():
    assert miles_between((41.8781, -87.6298), (39.7684, -86.1581)) == pytest.approx(164.6, abs=1.5)


@pytest.mark.parametrize("line", [CHI_INDY, CHI_LA])
def test_grid_stays_in_the_band_and_under_the_cap(line):
    points, spacing = band_grid([line], band_miles=40, max_points=200)
    assert 0 < len(points) <= 200
    assert all(min_to_line(p, line) <= 40 + 1 for p in points)
    assert spacing >= 8


def test_short_trip_gets_a_fine_grid_on_both_sides():
    points, spacing = band_grid([CHI_INDY], band_miles=40, max_points=200)
    assert spacing < 15
    # Points on both sides of the line, near the band edge.
    assert max(min_to_line(p, CHI_INDY) for p in points) > 30
    assert any(p[1] < -87.8 for p in points) and any(p[1] > -86.0 for p in points)


def test_long_trip_widens_the_spacing():
    _, short = band_grid([CHI_INDY], band_miles=40, max_points=200)
    _, long = band_grid([CHI_LA], band_miles=40, max_points=200)
    assert long > 2 * short


def test_several_routes_share_one_band():
    north = [(41.88, -87.63), (41.6, -86.5), (39.77, -86.16)]
    points, _ = band_grid([CHI_INDY, north], band_miles=40, max_points=200)
    assert len(points) <= 200


def test_thin_keeps_points_apart_from_each_other_and_from_existing():
    existing = [(40.0, -90.0)]
    candidates = [(40.0, -90.0), (40.05, -90.0), (40.5, -90.0), (40.52, -90.0), (41.0, -90.0)]
    kept = thin(candidates, existing, min_miles=10)
    assert kept == [(40.5, -90.0), (41.0, -90.0)]
