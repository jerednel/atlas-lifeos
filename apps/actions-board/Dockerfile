FROM node:22-alpine
WORKDIR /app
# No npm dependencies: the server, store and UI use only Node built-ins.
COPY lib ./lib
COPY bin ./bin
COPY public ./public
COPY server.mjs ./
ENV PORT=4747 ACTIONS_FILE=/data/actions.json
EXPOSE 4747
USER node
CMD ["node", "server.mjs"]
