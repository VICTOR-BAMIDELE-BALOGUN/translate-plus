FROM node:22-alpine
# su-exec: start as root only to hand the data volume to the app's user, then run as that user
RUN apk add --no-cache su-exec
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY index.mjs entrypoint.sh ./
RUN chmod +x entrypoint.sh
ENV PORT=8080 DATA_DIR=/data
EXPOSE 8080
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["node", "index.mjs"]
