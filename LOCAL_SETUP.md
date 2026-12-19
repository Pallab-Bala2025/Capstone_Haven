# Local Windows setup

Python 3.12 is installed in `../.tools/python`; the project environment is `.venv`.
Keep the parent `.tools` directory: the virtual environment uses that interpreter.
The packages are pinned in `requirements.txt`. Docker is optional for local use.

1. Edit `.env` and replace only the `OPENAI_API_KEY` placeholder with a dedicated project key that can access the Agents API and the model configured in `agents.py`.
2. Keep the generated `HAVEN_PASSWORD` private. The sign-in username is `haven`.
3. From this directory, run:

```powershell
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

Open http://127.0.0.1:8080. Stop the server with Ctrl+C. Sending chat messages makes billable API requests.

Run the offline checks:

```powershell
.\.venv\Scripts\python.exe -m unittest -v test_server test_verify
```

With the server running, check health and the sign-in challenge without a model call:

```powershell
.\.venv\Scripts\python.exe verify.py http://127.0.0.1:8080
```

The launcher reads unquoted NAME=value entries from `.env`. Optionally add `OPENAI_MODEL` to select a model your project can access. Do not enable the workshop memory or access labs in this standalone export. See README.md for Docker and HTTPS deployment.
