# AGENTS.md – Project Instructions for Codex

## Project Overview
This is an internal MVP to automate lead intake from email (IMAP) and visualize them in a Kanban board.
It is NOT a production SaaS yet.

## Tech Stack
- Frontend: React + Vite
- Backend: Node.js + Express
- Database: Prisma + SQLite
- Email: IMAP polling
- Monorepo structure

## Scope (Very Important)
- Internal use only
- No authentication
- No multi-tenant
- No billing
- No advanced workflow engine
- Focus on MVP simplicity

## Coding Rules
- Keep code simple and readable
- Avoid over-engineering
- Prefer clear functions over abstractions
- Do not add libraries unless necessary
- Explain changes in comments when useful

## Development Rules
- Work in small, verifiable steps
- One task = one clear deliverable
- Always update README if setup or scripts change
- Do not refactor unrelated code

## Definition of Done
- Code runs locally without errors
- `npm run dev` works
- Features requested in the task work as described
- No duplicate email processing

## Folder Structure
- apps/web → frontend
- apps/api → backend
- packages/shared → shared types (optional)

## Notes
- daysNoFollowUp is a derived value (do NOT store in DB)
- Status drives the Kanban columns
