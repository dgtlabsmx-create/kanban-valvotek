# DGTLABS Kanban MVP (Monorepo)

## Setup

1. `npm install`
2. Copy env examples:
   - `apps/api/.env.example` → `apps/api/.env`
   - `apps/web/.env.example` → `apps/web/.env`
3. Configure access key in `apps/api/.env`:
   - `ADMIN_ACCESS_KEY`
4. Run migrations:
   - `npm run db:migrate --workspace apps/api`
5. `npm run dev`

## URLs

- Web: http://localhost:5173
- API: http://localhost:3001

## Auto Refresh (Web)

- `VITE_AUTO_REFRESH=true|false`
- `VITE_REFRESH_INTERVAL_MS=15000`
- `VITE_SYNC_MODE=auto|manual` (auto calls `/sync/email/window` without inputs)

## Access Modes

- default public view: Kanban-only (no sync/export controls)
- `admin`: unlock from `Admin` button using `ADMIN_ACCESS_KEY` for full UI with sync/export buttons

## Prisma Studio

- `npm run db:studio --workspace apps/api`
