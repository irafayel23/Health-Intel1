"""Replay the published study explanation at fixed fitted parameters."""
import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np
from scipy.special import gammaln, logsumexp
from statsmodels.tsa.statespace.sarimax import SARIMAX

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'server/forecasting/conditional-cmp'))
from frozen_math import dist


def same(left, right):
    return math.isclose(left, right, rel_tol=1e-9, abs_tol=1e-10)


def step_month(month, offset):
    year, index = [int(part) for part in month.split('-')]
    year, index = divmod(year * 12 + index - 1 + offset, 12)
    return f'{year:04}-{index + 1:02}'


def last_matrix(values):
    return values[..., -1]


def replay(row, cutoff):
    model = row['model']
    history = [point for point in row['history'] if point['month'] <= cutoff]
    if not model or not history:
        return None
    series = [point['cases'] for point in history]
    params = model['params']
    spec = SARIMAX(
        series, order=model['order'], seasonal_order=model['seasonal_order'],
        trend='c' if 'intercept' in params else None,
        enforce_stationarity=True, enforce_invertibility=True,
    )
    fit = spec.filter([params[name] for name in spec.param_names])
    count = max(item['horizon'] for item in row['estimates'])
    forecast = fit.get_forecast(count).predicted_mean
    state = fit.filtered_state[:, -1]
    state_space = fit.filter_results
    transition = last_matrix(state_space.transition)
    design = last_matrix(state_space.design)[0]
    state_constant = last_matrix(state_space.state_intercept)
    observation_constant = float(last_matrix(state_space.obs_intercept)[0])
    weights = design @ transition
    constant = float(design @ state_constant + observation_constant)
    steps = []
    for horizon, expected in enumerate(forecast, 1):
        terms = [
            [index + 1, float(value), float(weight)]
            for index, (value, weight) in enumerate(zip(state, weights)) if weight != 0
        ]
        mean = constant + math.fsum(value * weight for _, value, weight in terms)
        if not same(mean, expected):
            raise ValueError(f'State components disagree at horizon {horizon}.')
        steps.append({'month': step_month(cutoff, horizon), 'constant': constant, 'terms': terms, 'mean': mean})
        state = transition @ state + state_constant
    for point in row['estimates']:
        if point['mean'] is None:
            continue
        step = steps[point['horizon'] - 1]
        if step['month'] != point['target'] or not same(max(0., step['mean']), point['mean']):
            raise ValueError('Fixed-parameter replay does not reproduce the saved forecast.')
        probability = point.get('probability')
        if probability and probability.get('nu') is not None:
            k, masses, _, _, _, log_lambda = dist(point['mean'], probability['nu'])
            saved = probability['distribution']
            if len(masses) != len(saved) or not np.allclose(masses, saved, rtol=1e-9, atol=1e-11):
                raise ValueError('Fixed-parameter COM-Poisson replay does not reproduce the saved distribution.')
            log_z = 0. if log_lambda is None else float(logsumexp(k * log_lambda - probability['nu'] * gammaln(k + 1)))
            step['cmp'] = {'lambda': 0. if log_lambda is None else math.exp(log_lambda), 'logZ': log_z, 'nu': probability['nu']}
    recent = []
    for position in range(max(0, len(history) - 13), len(history)):
        fitted = float(fit.fittedvalues[position])
        error = float(fit.filter_results.forecasts_error[0, position])
        recent.append([history[position]['month'], series[position], fitted, error])
    return {'steps': steps, 'recent': recent}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    data = json.loads((ROOT / 'server/data/mho-study-predictions-2027-q1.json').read_bytes())
    rows = {}
    for row in data['rows']:
        key = row['disease'] + '|' + row['barangay']
        try:
            rows[key] = replay(row, data['cutoff'])
        except ValueError as error:
            raise ValueError(f'{key}: {error}') from error
    document = {key: data[key] for key in ['model_version', 'dataset_version', 'cutoff']}
    document['rows'] = rows
    args.destination.write_text(json.dumps(document, ensure_ascii=False, allow_nan=False, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f"Verified {len(rows)} saved study model traces.")


if __name__ == '__main__':
    main()

