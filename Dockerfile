FROM node:20-slim

WORKDIR /app

COPY package.json plugin.json mcp_config.json hooks.json ./
COPY src ./src
COPY dist ./dist
COPY assets ./assets
COPY rules ./rules
COPY skills ./skills
COPY bin ./bin
COPY scripts ./scripts

ENV ARTICLE_STUDIO_APP_HTML=/app/dist/app.html
ENV ARTICLE_STUDIO_DATA_DIR=/tmp/article-studio-data

CMD ["node", "--no-warnings=ExperimentalWarning", "src/server.mjs"]
