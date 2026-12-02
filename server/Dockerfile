FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY index.mjs ./
ENV PORT=8080 DATA_DIR=/data
EXPOSE 8080
USER node
CMD ["node", "index.mjs"]
