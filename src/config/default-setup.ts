// The default setup script of the shared environment (D-75): new Harness repositories get a copy, and existing ones
// without env/setup.sh use it too. An empty file means no shared environment.
// What it installs by default is useful for every role; what only some teams need comes later, with commands starting
// with # so that they do not run. Quick to install. Versions are fixed, so change them here to upgrade; everything must
// install on both processor architectures.
import { tr } from '../lang/index.ts';

export const SETUP_FILE = 'env/setup.sh';

export const DEFAULT_SETUP = `#!/bin/bash
${tr`# The install script of the shared environment: the tools and system settings every thread has.
# It runs as root on a fresh Ubuntu 24.04 and is rebuilt in the background after a merge. Do not put secrets in it.`}
set -euo pipefail
arch=$(dpkg --print-architecture) ${tr`# amd64 or arm64`}
get() { curl -fsSL --retry 3 --retry-all-errors "$@"; }

${tr`# Common command-line and build tools`}
apt-get install -y --no-install-recommends \\
  build-essential file jq less python3 python3-pip python3-venv ripgrep rsync sqlite3 tree unzip xz-utils zip

${tr`# GitHub's command line`}
get https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/github-cli.gpg
echo "deb [arch=$arch signed-by=/usr/share/keyrings/github-cli.gpg] https://cli.github.com/packages stable main" \\
  > /etc/apt/sources.list.d/github-cli.list
apt-get update
apt-get install -y --no-install-recommends gh

${tr`# Node.js and its package managers`}
node=26.15.1
get "https://nodejs.org/dist/v$node/node-v$node-linux-\${arch/amd64/x64}.tar.xz" | tar xJ -C /usr/local --strip-components=1
npm install -g pnpm@12 yarn@1

${tr`# Feishu's official command line, for reading and writing Feishu Docs. The gateway adds the credential, so no sign-in is needed`}
npm install -g @larksuite/cli@1.0.101

${tr`# A package manager for Python, and libraries for Excel, Word, PowerPoint and PDF files, data analysis and charts`}
apt-get install -y --no-install-recommends poppler-utils
pip install --no-cache-dir --break-system-packages uv==0.14.0 \\
  openpyxl==3.1.5 xlrd==2.0.2 python-docx==1.2.0 python-pptx==1.0.2 pypdf==7.4.2 pandas==3.1.2 matplotlib==3.11.2

${tr`# A headless browser and Chinese fonts, for opening pages, screenshots and end-to-end tests`}
export PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
npm install -g playwright@1.66.1
playwright install --with-deps --only-shell chromium
apt-get install -y --no-install-recommends fonts-wqy-microhei libnss3-tools
cat >> /etc/environment <<'VARS'
PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
NODE_PATH=/usr/local/lib/node_modules
MATPLOTLIBRC=/etc/matplotlibrc
VARS
${tr`# Chinese text in charts uses the font installed above`}
printf 'font.family: DejaVu Sans, WenQuanYi Micro Hei\\naxes.unicode_minus: False\\n' > /etc/matplotlibrc

${tr`# Optional: delete the # at the start of the commands, and the environment is rebuilt after the merge`}

# Go
#go=1.27.5
#get "https://dl.google.com/go/go$go.linux-$arch.tar.gz" | tar xz -C /usr/local
#ln -s /usr/local/go/bin/go /usr/local/go/bin/gofmt /usr/local/bin/

# Java
#apt-get install -y --no-install-recommends openjdk-21-jdk-headless maven

${tr`# Local databases for tests. They are started in a thread when needed, not during installation`}
#printf '#!/bin/sh\\nexit 101\\n' > /usr/sbin/policy-rc.d
#chmod +x /usr/sbin/policy-rc.d
#apt-get install -y --no-install-recommends postgresql redis-server

${tr`# LibreOffice, for turning Office documents into PDFs or images and opening old formats such as .doc and .ppt`}
#apt-get install -y --no-install-recommends libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui

${tr`# Images, audio and video`}
#apt-get install -y --no-install-recommends imagemagick ffmpeg

${tr`# Add other tools and settings the team needs below, for example:`}
# echo 'TZ=Asia/Shanghai' >> /etc/environment
`;
