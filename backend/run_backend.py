import os
import sys
from pathlib import Path
import uvicorn

# Ensure the backend directory is in sys.path so 'main:app' resolves from any working directory
backend_dir = Path(__file__).resolve().parent
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

if __name__ == "__main__":
    print("Starting FlowSync FastAPI Backend on http://127.0.0.1:8000...")
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=False)

