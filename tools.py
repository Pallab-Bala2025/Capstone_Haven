"""Read-only evidence callback over an explicitly fictional property-claims pack."""
import json
from pathlib import Path
from openai.lib.beta.agents import pydantic_function_tool
from pydantic import BaseModel, ConfigDict, Field

ROOT = Path(__file__).resolve().parent
CLAIMS = {x["claim_id"]: x for x in json.loads((ROOT / "data/claims.json").read_text())}
POLICY = json.loads((ROOT / "data/policy.json").read_text())
# Lab: require contractor_report as well, observe the changed missing evidence, then restore.
REQUIRED_DOCUMENTS = ["incident_report", "repair_estimate"]

class ClaimArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    claim_id: str = Field(pattern=r"^CLM-[0-9]{3}$")
    reported_estimate_usd: float | None = Field(default=None, ge=0, le=1000000, allow_inf_nan=False)

def get_claim_evidence(arguments):
    """Validate, read, annotate provenance. Never change claim status or issue payment."""
    args = ClaimArgs.model_validate(arguments)
    if args.claim_id not in CLAIMS:
        raise ValueError("Unknown synthetic claim ID; no evidence available")
    record = CLAIMS[args.claim_id]
    received = {x["kind"] for x in record["documents"]}
    return json.dumps({
        **record,
        "policy_version": POLICY["version"], "policy_clauses": POLICY["clauses"],
        "missing_documents": [x for x in REQUIRED_DOCUMENTS if x not in received],
        "reported_estimate_usd": args.reported_estimate_usd,
        "reported_estimate_source": "current_user_report" if args.reported_estimate_usd is not None else None,
        "coverage_status": "requires_adjuster_review",
        "source_ids": [f"{args.claim_id}-record-v{record['record_revision']}", f"{POLICY['policy_id']}@{POLICY['version']}"] + [x["id"] for x in record["documents"]],
        "source": "synthetic claims case pack", "read_only": True,
    })

claim_tool = pydantic_function_tool(ClaimArgs, handler=get_claim_evidence,
    name="get_claim_evidence", description="Read fictional claim and policy evidence; annotate an optional user-reported estimate without persisting changes. No coverage decisions or payments.")
FUNCTION_TOOLS = [claim_tool]
