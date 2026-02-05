# DGTLABS Kanban MVP (Monorepo)

## Setup

1. `npm install`
2. Copy env examples:
   - `apps/api/.env.example` → `apps/api/.env`
   - `apps/web/.env.example` → `apps/web/.env`
3. Run migrations:
   - `npm run db:migrate --workspace apps/api`
4. `npm run dev`

## URLs

- Web: http://localhost:5173
- API: http://localhost:3001

## Prisma Studio

- `npm run db:studio --workspace apps/api`
