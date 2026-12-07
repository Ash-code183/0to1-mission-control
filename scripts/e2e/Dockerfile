# Clean machine for the end-to-end test: a fresh Debian with Node 22 and nothing of ours.
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends tmux git python3 curl ca-certificates procps rsync openssh-client jq \
 && rm -rf /var/lib/apt/lists/*
RUN useradd -m -s /bin/bash tester
USER tester
ENV HOME=/home/tester
ENV PATH=/home/tester/.local/bin:/opt/claude:$PATH
# uv for the private proxy (no docker inside the container), and a warm LiteLLM cache so the test
# measures our code, not a package download.
ARG LITELLM_VERSION=1.112.2
RUN curl -LsSf https://astral.sh/uv/install.sh | sh \
 && /home/tester/.local/bin/uvx --from "litellm[proxy]==${LITELLM_VERSION}" litellm --version >/dev/null 2>&1 || true
RUN git config --global user.name "E2E" && git config --global user.email "e2e@example.invalid" \
 && git config --global init.defaultBranch main
WORKDIR /home/tester
