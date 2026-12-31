from fastapi import APIRouter

from app.api.v1 import (
    analyses,
    assistant,
    auth,
    connections,
    datasets,
    health,
    reports,
    runs,
    setups,
    triggers,
    users,
    workflows,
)

router = APIRouter(prefix="/api/v1")
router.include_router(health.router)
router.include_router(auth.router)
router.include_router(users.router)
router.include_router(datasets.router)
router.include_router(analyses.router)
router.include_router(reports.router)
router.include_router(setups.router)
router.include_router(workflows.router)
router.include_router(assistant.router)
router.include_router(runs.router)
router.include_router(connections.router)
router.include_router(triggers.router)
router.include_router(triggers.hooks)
