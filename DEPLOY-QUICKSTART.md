# Darkroom / Photo AI Editor — quickest web deployment

## What is ready
- Node/Express web app
- Browser-based photo editing and retouching tools
- Render deployment configuration (`render.yaml`)
- Health endpoint (`/health`) for host checks
- 62 automated engine tests passed in the supplied project

## Publish it (requires a laptop or browser file upload workflow and a GitHub account)
1. Create a GitHub repository and upload the contents of this folder (not the enclosing ZIP folder).
2. In Render, choose **New + → Blueprint** and connect the GitHub repository.
3. Render reads `render.yaml` and creates the web service. Use the free plan if offered.
4. Wait for deployment; open the service URL and test photo upload/edit/export.
5. Add environment variables in Render only if you want server-side AI features:
   - `OPENAI_API_KEY` for generative edit and AI pro retouch
   - `REMOVE_BG_API_KEY` for background removal

Do not put real API keys in the frontend or commit `.env` to GitHub.

## Run locally
- `npm install`
- `npm start`
- Open `http://localhost:3000`

## Health check
- `GET /health` returns `{ "ok": true, "app": "photo-ai-editor" }`

Note: Hosting accounts, API keys, and final visual browser QA are not configured/verified by this package.
