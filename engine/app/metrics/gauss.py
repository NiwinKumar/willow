"""scipy.ndimage.gaussian_filter for 2-D images with OpenCV's separable filter.

scipy's filter runs on one core; cv2.sepFilter2D with scipy's own kernels (radius
int(4 * sigma + 0.5), the same derivative polynomials) and scipy's 'reflect' edges is the same
filter. Used for the lines Hessian and the evenness smoothing (~6% of a check-in's CPU).
"""

import cv2
import numpy as np

TRUNCATE = 4.0  # scipy.ndimage's default kernel reach, in sigmas


def kernel1d(sigma: float, order: int) -> np.ndarray:
    """scipy.ndimage._filters._gaussian_kernel1d(sigma, order, radius), as written there."""
    radius = int(TRUNCATE * sigma + 0.5)
    exponent_range = np.arange(order + 1)
    sigma2 = sigma * sigma
    x = np.arange(-radius, radius + 1)
    phi_x = np.exp(-0.5 / sigma2 * x**2)
    phi_x = phi_x / phi_x.sum()
    if order == 0:
        return phi_x
    # f(x) = q(x) * phi(x) = q(x) * exp(p(x)); f'(x) = (q'(x) + q(x) * p'(x)) * phi(x)
    q = np.zeros(order + 1)
    q[0] = 1
    d = np.diag(exponent_range[1:], 1)  # coefficients of q'(x)
    p = np.diag(np.ones(order) / -sigma2, -1)  # coefficients of q(x) * p'(x)
    q_deriv = d + p
    for _ in range(order):
        q = q_deriv.dot(q)
    q = (x[:, None] ** exponent_range).dot(q)
    return q * phi_x


def gaussian_filter(image: np.ndarray, sigma: float, order: int | tuple = 0) -> np.ndarray:
    """ndimage.gaussian_filter(image, sigma, order) for a 2-D float32 / float64 image (mode
    'reflect'), in the image's float type. order: one int, or (rows, cols)."""
    if image.ndim != 2 or image.dtype not in (np.float32, np.float64):
        raise ValueError("gaussian_filter takes a 2-D float32 or float64 image")
    o_rows, o_cols = (order, order) if isinstance(order, int) else order
    # scipy correlates with the kernel reversed (an odd-order derivative changes sign)
    k_rows = kernel1d(sigma, o_rows)[::-1].astype(image.dtype)[:, None]
    k_cols = kernel1d(sigma, o_cols)[::-1].astype(image.dtype)[:, None]
    depth = cv2.CV_32F if image.dtype == np.float32 else cv2.CV_64F
    return cv2.sepFilter2D(image, depth, k_cols, k_rows, borderType=cv2.BORDER_REFLECT)
