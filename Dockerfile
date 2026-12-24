FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci
# 只複製建置需要的檔案，不用 COPY . .：資料夾裡的私人檔案不能進映像檔
COPY tsconfig.json ./
COPY src ./src
COPY assets ./assets
RUN npx tsc -p tsconfig.json && npm prune --omit=dev
CMD ["node", "dist/src/job/main.js"]
