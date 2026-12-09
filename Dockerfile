FROM node:20-alpine
WORKDIR /app
RUN apk add --no-cache unzip
COPY TOYIN-CENEMA-APP.zip /tmp/TOYIN-CENEMA-APP.zip
RUN mkdir -p /tmp/toyin-extract \
 && unzip -q /tmp/TOYIN-CENEMA-APP.zip -d /tmp/toyin-extract \
 && if [ -f /tmp/toyin-extract/TOYIN-CENEMA/package.json ]; then cp -a /tmp/toyin-extract/TOYIN-CENEMA/. /app/; \
    elif [ -f /tmp/toyin-extract/package.json ]; then cp -a /tmp/toyin-extract/. /app/; \
    else echo 'Could not find package.json in TOYIN-CENEMA-APP.zip' >&2; exit 1; fi \
 && rm -rf /tmp/toyin-extract /tmp/TOYIN-CENEMA-APP.zip \
 && npm install --omit=dev
ENV NODE_ENV=production
EXPOSE 3000
CMD ["npm", "start"]
