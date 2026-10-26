from fastapi import APIRouter

from app.api.routes import (
    admin_rag,
    agent,
    alerts,
    auth,
    fleet,
    health,
    historical_analytics,
    incident,
    rag,
    simulation,
    telemetry,
    users,
    vehicle_health,
    vehicles,
    workflow,
)

api_router = APIRouter()

api_router.include_router(health.router, prefix="/health", tags=["Health"])
api_router.include_router(auth.router, prefix="/auth", tags=["Auth"])
api_router.include_router(users.router, tags=["Me"])
api_router.include_router(vehicles.router, prefix="/vehicles", tags=["Vehicles"])
api_router.include_router(
    telemetry.router,
    prefix="/vehicles/{vehicle_id}/telemetry",
    tags=["Telemetry"],
)
api_router.include_router(
    vehicle_health.router,
    prefix="/vehicles/{vehicle_id}/health",
    tags=["Vehicle Health"],
)
api_router.include_router(
    historical_analytics.router,
    prefix="/vehicles/{vehicle_id}/historical-analytics",
    tags=["Historical Analytics"],
)
api_router.include_router(
    agent.router,
    prefix="/vehicles/{vehicle_id}/agent",
    tags=["Agent"],
)
api_router.include_router(
    simulation.vehicle_simulation_router,
    prefix="/vehicles/{vehicle_id}/simulation",
    tags=["Simulation"],
)
api_router.include_router(
    simulation.simulations_router,
    prefix="/simulations",
    tags=["Simulation"],
)
api_router.include_router(rag.router, prefix="/rag", tags=["RAG"])
api_router.include_router(admin_rag.router, prefix="/admin", tags=["Admin RAG"])
api_router.include_router(fleet.router, prefix="/fleet", tags=["Fleet"])
api_router.include_router(workflow.router, prefix="", tags=["Workflow"])
api_router.include_router(
    alerts.router,
    prefix="/vehicles/{vehicle_id}/alerts",
    tags=["Alerts"],
)
api_router.include_router(incident.router, prefix="/vehicles", tags=["Incidents"])
