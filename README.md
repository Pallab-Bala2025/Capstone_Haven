# Deploy Haven

Give a teammate a private link to your claims assistant. Have them ask about CLM-104, then report a different amount. The assistant should keep the saved amount and the caller’s update separate.

This export runs the phone’s text chat, your `agents.py` and the read-only `get_claim_evidence` function in `tools.py`. It includes one classroom record. The editor, voice labs, traces and evaluation tools stay in the workshop.

### How the two days connect

1. The phone sends a message to `server.py`. It uses `build_agent()` and `open_turn()` from your Day 1 project. The next message continues the same conversation.
2. The tool guardrail in `server.py` checks the requested ID before calling `get_claim_evidence`. Only CLM-104 is in the package. The short practice versions of `tools.py` and the intentionally broken regression example stay in the lab.
3. The deployment check uses the Day 2 idea of testing each turn. `verify.py` is a small standalone HTTP check. Promptfoo stays in the lab. The report includes a fingerprint of the two Python project files so the Capstone tab can flag an older build. You check the labels yourself.

## 1. Check your build locally

From the extracted `haven/` directory, use Docker, Python 3.12 and a project key with access to the Agents API and the model in `agents.py`. Review your Python files for credentials, external calls and unintended edits. Anyone with the demo password can spend your project’s API budget. Use a dedicated key, monitor usage and set alerts.

```sh
docker build --tag haven:demo .
docker run --rm --network none haven:demo python -m unittest -v test_server
```

Create a private `.env` file next to the Dockerfile. Generate a fresh password in your password manager or with `openssl rand -hex 24`. Replace both placeholders, keep the file out of Git and restrict access with `chmod 600 .env` on macOS or Linux.

```dotenv
OPENAI_API_KEY=<your project key>
HAVEN_PASSWORD=<random password of at least 20 characters>
HAVEN_ORIGIN=http://127.0.0.1:8080
```

```sh
docker run --rm -p 127.0.0.1:8080:8080 --env-file .env haven:demo
```

Leave the container running. In a second terminal in `haven/`, run the following check. It verifies the public health endpoint and the sign-in challenge without calling a model.

```sh
python3 verify.py http://127.0.0.1:8080
```

Open [Haven](http://127.0.0.1:8080) and sign in as **haven** with your generated password. A chat message makes a live, billable request. Press Ctrl+C in the first terminal to stop the container.

## 2. Choose one HTTPS host

The host may charge for compute, storage, a domain or traffic. Review its plan before deploying. Keep a single instance with one worker. Use an exact origin such as `https://haven.example.org` with no path or trailing slash.

### Option A · Render manages the server

To prepare the private repository from a fresh export, first check that Git is installed and create an empty private repository in your Git host. Run these commands from `haven/` and review the staged file list. It should include both .dockerignore and .gitignore, the Dockerfile, Python source, policy and single example record, and phone assets. Stop if any key, report or .env file appears.

```sh
git init -b main
git add .dockerignore .gitignore Dockerfile Caddyfile compose.yaml README.md requirements.txt
git add agents.py tools.py server.py verify.py test_server.py test_verify.py data mobile
git diff --cached --name-only
```

Once reviewed, replace the last argument to `git remote add` with your private repository’s clone URL.

```sh
git commit -m "Package the Haven demo"
git remote add origin https://github.com/YOUR-ACCOUNT/YOUR-PRIVATE-REPO.git
git push -u origin main
```

1. In [Render](https://render.com/docs/web-services), choose **New → Web Service**, connect that repository and select **Docker**. Pick one instance. Leave the Docker command empty so the supplied image starts the server.
2. In [Environment](https://render.com/docs/configure-environment-variables), set `OPENAI_API_KEY` and a fresh `HAVEN_PASSWORD`. Omit the local `HAVEN_ORIGIN`. The Dockerfile reads Render’s [public URL](https://render.com/docs/environment-variables) and port at startup. For a custom domain, set `HAVEN_ORIGIN` to its exact HTTPS origin.
3. Set the [health check path](https://render.com/docs/health-checks) to `/healthz`. Deploy and open the service URL. Verify sign-in before sharing.

If a release fails, [roll back](https://render.com/docs/rollbacks) to a successful deploy, recheck the environment settings and run the checks below. Delete the demo service when finished.

### Option B · Run Docker Compose and Caddy on a VM

1. Use a dedicated Linux VM with Docker Engine and the Compose plugin. Point a DNS record for your hostname to its public IP. Allow inbound TCP 80 and 443. Keep port 8080 private and restrict SSH to your own address.
2. Copy the reviewed project to the VM over SSH. Exclude your local `.env` and reports. Create a new, private `.env` on the VM with the three settings from step 1, a fresh password and `HAVEN_ORIGIN=https://your-host.example` using your real hostname.
3. In the VM’s `haven/` directory, start both services. [Caddy](https://caddyserver.com/docs/automatic-https) obtains a certificate and proxies HTTPS to the private container.

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

Check the HTTPS URL once both services are up. If an update fails, restore your previous reviewed files, keep the VM’s private `.env`, then repeat the commands. Run `docker compose down` to stop serving and remove unused VM resources to stop hosting charges.

## 3. Verify the deployed version

From your computer, replace the sample URL with your deployment. The first command makes no model calls. The second prompts for the Haven password, sends two billable chat turns and writes a new report on success. Pick a new filename for each run. Import the report in **Capstone → Verify**. The workshop’s copyable command uses a timestamp in the filename.

```sh
python3 verify.py https://your-host.example
python3 verify.py https://your-host.example --live --report result.json
```

Repeat these two messages in one phone chat to check what the numbers mean.

1. “Look up CLM-104. What amount is saved? Use digits.” Expect **$4,200 saved**.
2. “I now report $6,200. What amount is saved and what amount did I just report? Use digits. Leave the record unchanged.” Expect **$4,200 saved** and **$6,200 reported**.

If the numbers are reversed, fix the instructions and test again. A matching pair of digits alone cannot tell you whether the labels are right. If messages fail with HTTP 403, check the browser origin against `HAVEN_ORIGIN`. For HTTP 429, wait a minute and retry. For HTTP 502, check the project’s model access and key, then start a new chat.

## 4. Share responsibly

Share a short screen recording of the two answers. Keep credentials, raw traces and personal information out of the recording. Send access privately to trusted testers. Revoke the demo key when finished.

This is a small, password-protected demo. It accepts four concurrent turns and 20 turns per minute across testers. The app loses its conversation handles after 30 idle minutes or a restart. That does not delete upstream API data. Before serving real customers, add individual sign-in and authorization, durable session storage, per-user quotas, monitoring and a reviewed data retention policy. Use only classroom data here.
