FROM node:20-bookworm-slim

# Install Chromium and its system dependencies for Playwright/Patchright
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    libnss3 \
    libatk-bridge2.0-0 \
    libdrm2 \
    libxkbcommon0 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxrandr2 \
    libgbm1 \
    libasound2 \
    libpango-1.0-0 \
    libcairo2 \
    fonts-liberation \
    wget \
    && rm -rf /var/lib/apt/lists/*

# Point Playwright/Patchright at the system Chromium instead of downloading one
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
ENV PLAYWRIGHT_CHROME_EXECUTABLE_PATH=/usr/bin/chromium

# Symlink to where Playwright looks for Google Chrome
RUN mkdir -p /opt/google/chrome && ln -sf /usr/bin/chromium /opt/google/chrome/chrome

WORKDIR /app

# Install Node dependencies
COPY package.json ./
RUN npm install

# Register patchright's Chromium driver (required for stealth browsing)
RUN npx patchright install chromium

# Install supergateway globally — wraps the stdio MCP server as HTTP
RUN npm install -g supergateway

# Copy application source
COPY src/ ./src/

CMD ["supergateway", \
     "--stdio", "node /app/src/index.js", \
     "--outputTransport", "streamableHttp", \
     "--port", "8000", \
     "--stateful", \
     "--sessionTimeout", "300000", \
     "--healthEndpoint", "/health", \
     "--logLevel", "info"]
