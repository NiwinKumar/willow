"""gaussian_filter is scipy.ndimage.gaussian_filter (to float rounding)."""

import numpy as np
import pytest
from scipy import ndimage

from app.metrics.gauss import gaussian_filter


@pytest.mark.parametrize("order", [0, (0, 2), (2, 0), (1, 1)])
@pytest.mark.parametrize("dtype", [np.float32, np.float64])
def test_same_as_scipy(order, dtype):
    img = np.random.default_rng(0).random((90, 70)).astype(dtype)
    got = gaussian_filter(img, 3.3, order)
    assert got.dtype == dtype
    np.testing.assert_allclose(got, ndimage.gaussian_filter(img, 3.3, order=order), atol=1e-6)
