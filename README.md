# Dr Nala Breed Recommendation

This app recommends dog breeds from questionnaire answers using data from `dog_breeds/` and PostgreSQL persistence for both dataset records and model artifacts.

## What Changed

- Migrated from purchase/product recommendations to Dr Nala breed recommendations.
- Added PostgreSQL schema + SQL seed pipeline under `sql/`.
- Added backend API in `server/` to serve:
  - `GET /api/questionnaire`
  - `GET /api/breeds`
  - `GET /api/model/latest`
  - `POST /api/recommendations`
- Frontend now renders a questionnaire and recommended breed cards.
- Web worker now loads persisted TF.js model artifacts (if available) and runs inference; it falls back to rule-based scoring when artifacts are missing.

## Setup

1. Install dependencies:
```bash
npm install
```

2. Configure environment:
```bash
cp .env.example .env
```

3. Create and seed PostgreSQL database:
```bash
psql "$DATABASE_URL" -f sql/001_schema.sql
psql "$DATABASE_URL" -f sql/002_seed_dog_breeds.sql
psql "$DATABASE_URL" -f sql/003_seed_questionnaire.sql
psql "$DATABASE_URL" -f sql/004_seed_model_placeholder.sql
```

4. Start app:
```bash
npm start
```

5. Open:
`http://localhost:3000`

## Persisted Model Artifacts

Model artifacts are expected in `model_artifacts`:
- `model_topology` (JSON)
- `weight_specs` (JSON)
- `weight_data_base64` (base64-encoded weights blob)

If these fields are empty, the app remains functional via fallback scoring until artifacts are uploaded.
