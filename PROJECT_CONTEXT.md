# Deal & Price Tracker - Project Context

## Tech Stack
- **Backend:** Python (Async REST API)
- **Database:** Supabase (PostgreSQL)
- **Notifications:** Firebase Cloud Messaging (FCM)
- **Mobile App:** React Native (Expo + TypeScript)

## Folder Structure
- `backend/` - Python API server and database connections
- `scraper/` - Price scraping scripts and schedulers
- `ai/` - AI logic for deal filtering and analysis
- `mobile/` - React Native Expo mobile application

## Coding Rules
- Always use strict TypeScript types in `mobile/`.
- Use async/await for network and database calls in Python.
- Keep secrets and API keys in `.env` files (never commit them to Git).
