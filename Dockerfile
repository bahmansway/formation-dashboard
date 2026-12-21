FROM node:22-bookworm-slim
# Tesseract reads the passport MRZ (ocr/mrz.traineddata, BSD-3, DoubangoTelecom/tesseractMRZ)
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production
CMD ["node", "server.js"]
