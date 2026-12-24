FROM node:24-bookworm-slim AS node-runtime

FROM python:3.12-slim-bookworm
WORKDIR /app
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=node-runtime /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl libgomp1 \
    && rm -rf /var/lib/apt/lists/*
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1
COPY package.json package-lock.json prisma.config.ts tsconfig.json ./
COPY prisma ./prisma
RUN npm ci --include=dev
COPY ml-service/requirements-runtime.txt ./ml-service/requirements-runtime.txt
RUN pip install --no-cache-dir -r ml-service/requirements-runtime.txt
COPY backend ./backend
COPY ml-service/app ./ml-service/app
COPY ml-service/src ./ml-service/src
COPY ml-service/artifacts/recovery_probability_v1.joblib ml-service/artifacts/recovery_portable_components_v1.joblib ml-service/artifacts/xgboost_estimator_v1.ubj ./ml-service/artifacts/
COPY ml-service/reports/stage5_selection_lock.json ml-service/reports/stage5_validation_comparison.json ml-service/reports/stage5_holdout_metrics.json ml-service/reports/stage7_policy_benchmark.json ./ml-service/reports/
COPY ml-service/data/processed/split_manifest.json ml-service/data/processed/stage5_validation_predictions.csv ./ml-service/data/processed/
COPY data/eval_metrics.json data/baseline_report.json ./data/
COPY deploy/start-render.sh ./deploy/start-render.sh
RUN useradd --create-home --uid 10001 simulator
USER simulator
ENV HOME=/home/simulator PORT=10000 NODE_ENV=production
EXPOSE 10000
CMD ["bash","/app/deploy/start-render.sh"]
