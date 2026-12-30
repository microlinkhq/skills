#!/usr/bin/env python3
"""gitlab_pipeline.py <group/name> <number> [--hold | --release]

Waits for the merge request's pipeline on its head commit to finish, prints
one line with its status, and exits 0 only when it succeeded. That pipeline
can run in the fork or in the main project, and a merged results pipeline
runs on a merge commit whose last parent is the head. The head is read again
on every poll, so a push while waiting moves the wait to the new head.

--hold cancels that pipeline when none of its jobs has ended yet, trigger jobs
included. --release starts the cancelled jobs of the head's pipeline again, and
waits first for a cancel that is still in progress. Both end only when GitLab
reports the new status, which can lag behind the request.
"""
import json
import os
import subprocess
import sys
import time
import urllib.parse

CANCELING = 'canceling'
CANCELED = 'canceled'
FINISHED = {'success', 'failed', CANCELED, 'skipped', 'manual'}
STOPPED = FINISHED | {CANCELING}
ENDED_JOBS = 'per_page=1&scope[]=success&scope[]=failed'
POLL_SECONDS = float(os.environ.get('LOOP_REVIEW_POLL_SECONDS', 30))


def api(path, *options):
    return json.loads(subprocess.run(['glab', 'api', path, *options], check=True, capture_output=True, text=True).stdout)


def head_pipeline(project, number):
    """The merge request's pipeline when it ran on the head commit, or on a merge of it; otherwise None."""
    merge_request = api(f"projects/{urllib.parse.quote(project, safe='')}/merge_requests/{number}")
    pipeline = merge_request.get('head_pipeline')
    if not pipeline or pipeline['sha'] == merge_request['sha']:
        return pipeline
    commit = api(f"projects/{pipeline['project_id']}/repository/commits/{pipeline['sha']}")
    parents = commit['parent_ids']
    return pipeline if len(parents) > 1 and parents[-1] == merge_request['sha'] else None


def path_of(pipeline):
    return f"projects/{pipeline['project_id']}/pipelines/{pipeline['id']}"


def any_job_ended(pipeline):
    return any(api(f'{path_of(pipeline)}/{kind}?{ENDED_JOBS}') for kind in ('jobs', 'bridges'))


def change(pipeline, action, is_done):
    api(f'{path_of(pipeline)}/{action}', '--method', 'POST')
    while not is_done(api(path_of(pipeline))['status']):
        time.sleep(POLL_SECONDS)


def hold(project, number):
    pipeline = head_pipeline(project, number)
    if not pipeline or pipeline['status'] in STOPPED:
        return 'nothing to hold'
    if any_job_ended(pipeline):
        return f"pipeline {pipeline['id']} left running: some of its jobs ended"
    change(pipeline, 'cancel', lambda status: status in STOPPED)
    return f"pipeline {pipeline['id']} held"


def release(project, number):
    while (pipeline := head_pipeline(project, number)) and pipeline['status'] == CANCELING:
        time.sleep(POLL_SECONDS)
    if not pipeline or pipeline['status'] != CANCELED:
        return 'nothing to release'
    change(pipeline, 'retry', lambda status: status != CANCELED)
    return f"pipeline {pipeline['id']} released"


def wait(project, number):
    while True:
        pipeline = head_pipeline(project, number)
        if pipeline and pipeline['status'] in FINISHED:
            print(f"pipeline {pipeline['id']} in project {pipeline['project_id']}: {pipeline['status']}")
            return 0 if pipeline['status'] == 'success' else 1
        time.sleep(POLL_SECONDS)


def main(project, number, mode=None):
    if mode is None:
        return wait(project, number)
    print({'--hold': hold, '--release': release}[mode](project, number))
    return 0


if __name__ == '__main__':
    if len(sys.argv) < 3 or sys.argv[3:] not in ([], ['--hold'], ['--release']):
        sys.exit('usage: gitlab_pipeline.py <group/name> <number> [--hold | --release]')
    sys.exit(main(*sys.argv[1:]))
