# MCP dependency compatibility

Verified source-level compatibility for the first implementation:

| Package | Constraint | Reason |
|---|---|---|
| FastMCP | `fastmcp-slim[server]==3.4.13` | Stable 3.x line supporting Python 3.10 and Streamable HTTP |
| FastAPI | `==0.162.5` | Latest verified FastAPI release retaining Python 3.10 |
| Starlette | `==1.7.0` | Python 3.10 compatible and above FastMCP's `1.0.1` minimum |
| HTTPX | `==0.28.1` | Satisfies FastMCP 3.4.13's `>=0.28.1,<1.0` requirement |
| Pydantic | `>=2.11.7,<3` | FastMCP's declared lower bound |
| Uvicorn | `>=0.35.0` | FastMCP server extra requirement |

FastMCP 3.4.13 and the MCP Python SDK 1.24.0 both declare Python >=3.10. The MCP SDK 1.x line supports protocol revisions through 2025-11-25; clients negotiating later protocol revisions are not claimed compatible.

No CUDA, PyTorch, model, or native-wheel dependency is changed. The dependency resolver and clean Docker build still need to be executed in the project environment before production use.
