# Dr Nala Breed Recommendation

AI-first dog breed recommendation app that trains a TensorFlow model, stores model artifacts in PostgreSQL, and serves ranked breed recommendations from a questionnaire.

## Project context

This is a **study project** built to explore end-to-end AI product flow: data normalization, model training, artifact persistence, and recommendation serving.

Dataset source:
- Kaggle: [Dog Breeds Dataset](https://www.kaggle.com/datasets/sujaykapadnis/dog-breeds/data)

## Overview

This project combines:
- Dog breed datasets in `dog_breeds/`
- A Node/Express API
- PostgreSQL as the source of truth for traits, questionnaire, and model artifacts
- A browser UI + web worker for model loading and recommendation

The app supports both:
- **ML inference mode** (when trained artifacts exist in DB)
- **Rule-based fallback mode** (when artifacts are missing)

## End-to-end flow

1. User opens the app and loads questionnaire + breed catalog from API.
2. User clicks **Train Model** (one-time initial setup, or anytime to retrain).
3. Backend runs the training script and stores tensors/artifacts in `model_artifacts`.
4. Frontend syncs the latest model into the worker.
5. User answers questionnaire and clicks **Recommend Breeds**.
6. Worker returns ranked recommendations (ML model if available, fallback otherwise).

## Important first-run step

After first setup, the user **must click `Train Model` once** in the UI to populate tensor/model artifacts in the database (`model_topology`, `weight_specs`, `weight_data_base64`).

Without this step, recommendations still work but run in rule-based fallback mode.

## Normalization and training flows

### Data normalization flow

1. Raw CSV files from `dog_breeds/` are loaded into staging tables via `sql/002_seed_dog_breeds.sql`.
2. Breed names are normalized (spacing/apostrophes variants) to avoid join mismatches across files.
3. Traits are split into:
   - **ordinal** (`1..5` scores) -> `breed_trait_ordinal`
   - **categorical** (coat type/length) -> `trait_options` + `breed_trait_categorical`
4. Rank columns (`2013..2020`) are unpivoted into `breed_rank_history`.
5. At runtime, API vectorization normalizes ordinal values to `0..1` and one-hot encodes categorical traits.

### Model training flow

1. User clicks **Train Model** (UI).
2. Frontend calls `POST /api/model/train`.
3. Backend executes `scripts/train-and-store-model.js`.
4. Script reads normalized trait data from PostgreSQL and builds breed vectors.
5. Script generates synthetic questionnaire/user preference vectors and positive/negative training pairs.
6. TensorFlow model is trained as a compatibility classifier on pair inputs `[user_vector + breed_vector]`.
7. Trained artifacts are serialized and stored in `model_artifacts`:
   - `model_topology`
   - `weight_specs`
   - `weight_data_base64`
   - `vector_schema`
   - `metadata`
8. Frontend syncs the latest artifacts into the worker and recommendations switch to ML inference mode.

## Architecture

### Frontend
- `index.html` + `style.css`: UI layout and styling
- `src/index.js`: main UI orchestration and state
- `src/service/ApiService.js`: API calls
- `src/service/ModelSyncService.js`: worker messaging wrapper
- `src/workers/modelTrainingWorker.js`: model load + inference + fallback scoring
- `src/events/constants.js`: worker action/event constants

### Backend
- `server/index.js`: API routes + training trigger endpoint
- `server/db.js`: PostgreSQL connection pool

### Data/Training
- `dog_breeds/`: raw breed CSV data
- `sql/001_schema.sql`: normalized schema
- `sql/002_seed_dog_breeds.sql`: staging + normalization + seed
- `sql/003_seed_questionnaire.sql`: questionnaire seed
- `sql/004_seed_model_placeholder.sql`: initial model registry/artifact placeholder
- `scripts/train-and-store-model.js`: training pipeline and artifact storage

## API endpoints

- `GET /api/health`
- `GET /api/questionnaire`
- `GET /api/breeds`
- `GET /api/model/latest`
- `POST /api/recommendations`
- `POST /api/model/train` (runs training script and stores artifacts)

## Usage video

Project usage walkthrough:
- Google Drive video: [Gravando 2026-02-22 210548.mp4](https://drive.google.com/file/d/1qrKGN-vA47a0IxpFbmrwHSGpw1jJEVo0/view?usp=sharing)

## Project structure

```text
dr_nala_breed_recommendation/
├── dog_breeds/
├── scripts/
│   └── train-and-store-model.js
├── server/
│   ├── db.js
│   └── index.js
├── sql/
│   ├── 001_schema.sql
│   ├── 002_seed_dog_breeds.sql
│   ├── 003_seed_questionnaire.sql
│   └── 004_seed_model_placeholder.sql
├── src/
│   ├── events/constants.js
│   ├── service/ApiService.js
│   ├── service/ModelSyncService.js
│   ├── workers/modelTrainingWorker.js
│   └── index.js
├── index.html
├── style.css
└── package.json
```

## Clone and setup

### 1) Clone

```bash
git clone https://github.com/syanCS/<your-repo-name>.git
cd dr_nala_breed_recommendation
```

### 2) Install dependencies

```bash
npm install
```

### 3) Configure environment

```bash
cp .env.example .env
```

Set `DATABASE_URL` in `.env` to your PostgreSQL instance.

### 4) Create database and seed data

```bash
psql "$DATABASE_URL" -f sql/001_schema.sql
psql "$DATABASE_URL" -f sql/002_seed_dog_breeds.sql
psql "$DATABASE_URL" -f sql/003_seed_questionnaire.sql
psql "$DATABASE_URL" -f sql/004_seed_model_placeholder.sql
```

### 5) Start app

```bash
npm start
```

Open `http://localhost:3000`.

### 6) First-time training (required)

In the UI, click **Train Model** once to generate and store model tensors/artifacts in PostgreSQL.

## Model artifact storage

Model artifacts are stored in `model_artifacts`:
- `model_topology` (JSONB)
- `weight_specs` (JSONB)
- `weight_data_base64` (TEXT)
- `vector_schema` (JSONB)
- `metadata` (JSONB)

These artifacts are loaded by `/api/model/latest` and synced into the web worker.
