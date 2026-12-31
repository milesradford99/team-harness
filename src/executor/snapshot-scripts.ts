// What the platform always does for a snapshot (D-75): which Ubuntu to start from, and what runs before and after the
// team's script. What the team installs is not here but in env/setup.sh of the Harness repository.

export interface Download {
  url: string;
  sha256: string;
}
/**
 * A snapshot starts from these two. Node is a fixed official release: the one on the machine may need shared libraries
 * that the snapshot does not have, so it cannot be brought in.
 */
interface Origin {
  base: Download;
  node: Download;
}

const UBUNTU = 'https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.5-base';
const NODEJS = 'https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux';
const ORIGINS: Partial<Record<NodeJS.Architecture, Origin>> = {
  x64: {
    base: {
      url: `${UBUNTU}-amd64.tar.gz`,
      sha256: 'e77b6f10c2590cef872b33ee9f635a0e3fd1f57fb074c0e52b5c7f56147a0c86',
    },
    node: { url: `${NODEJS}-x64.tar.gz`, sha256: 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937' },
  },
  arm64: {
    base: {
      url: `${UBUNTU}-arm64.tar.gz`,
      sha256: 'a91d5a93010193712d346d761372b7c9db6dfcf093893161c64ca107f05914f2',
    },
    node: { url: `${NODEJS}-arm64.tar.gz`, sha256: 'b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8' },
  },
};
export const ORIGIN = ORIGINS[process.arch];

/** Given to the build process (snapshot-build.ts). */
export interface BuildRequest {
  /** Install into this directory, which does not exist yet. */
  into: string;
  /** Downloaded archives go here and are used again next time. */
  cache: string;
  origin: Origin;
  prepare: string;
  script: string;
  /** The outbound proxy; only given if the machine can only get online through one. */
  parentProxy?: string;
}

/**
 * An ordinary user acts as root in a namespace of their own: user 0 is the user itself, and the others are the subuids
 * the system assigned to it (needs uidmap).
 */
export const AS_ROOT = ['--user', '--map-root-user', '--map-auto', '--'];

/** What the platform puts into the snapshot: its own Node, the build scripts and the login environment. */
export const OWN = '/.th';
export const NODE = `${OWN}/node`;
/**
 * The sandbox needs socat to reach its proxy, so keep a separate copy: if the thread deletes or replaces the one in the
 * system, it can still connect.
 */
export const TOOLS = `${OWN}/bin`;
export const ENV_FILE = `${OWN}/env`;
/**
 * Commands that were there before the team's script, one per line; in direct mode the machine's own are used for these
 * (D-86).
 */
export const BASE_FILE = `${OWN}/base`;
/** In direct mode, where the machine's whole system is in the shared environment. */
export const MACHINE = `${OWN}/machine`;

/**
 * Before the team's script: installs the few things the sandbox cannot do without. A thread has only one ordinary user,
 * who also owns the snapshot's files and can change them anyway; fakeroot only makes installers such as apt believe
 * they are root. bubblewrap is for programs that start sandboxes of their own, such as Team Harness's own tests: in
 * direct mode, they and the sandbox have to be in the same system, or they cannot find their own files. The sandbox's
 * proxy signs HTTPS again with a temporary CA, and apt ignores environment variables, so write it into its
 * configuration here.
 */
export const PREPARE = `
apt-get -q update
apt-get -qy install --no-install-recommends socat git curl ca-certificates fakeroot procps bubblewrap
cat > /usr/local/bin/sudo <<'SUDO'
#!/bin/sh
while [ $# -gt 0 ]; do
  case "$1" in
    -u | -g | -h | -p) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
[ "$(id -u)" = 0 ] && exec "$@"
[ -n "$SSL_CERT_FILE" ] && printf 'Acquire::https::CAInfo "%s";\\n' "$SSL_CERT_FILE" > /etc/apt/apt.conf.d/91team-harness-ca
FAKEROOTDONTTRYCHOWN=1 exec fakeroot -- "$@"
SUDO
chmod 755 /usr/local/bin/sudo
for d in $(echo "$TH_PATH" | tr : ' '); do ls "$d" 2>/dev/null || true; done > ${BASE_FILE}
`;

/**
 * After the team's script: notes which environment variables a login has, gives all files to one user (a thread has no
 * others) and removes what should not be shared.
 */
export const FINISH = `
mkdir -p /etc/apt/apt.conf.d /var/lib/apt/lists/partial /var/cache/apt/archives/partial
echo 'APT::Sandbox::User "root";' > /etc/apt/apt.conf.d/90team-harness
rm -rf /var/cache/apt/archives/*.deb
grep -q "^[^:]*:[^:]*:$TH_UID:" /etc/passwd || echo "agent:x:$TH_UID:$TH_GID::/root:/bin/bash" >> /etc/passwd
grep -q "^[^:]*:[^:]*:$TH_GID:" /etc/group || echo "agent:x:$TH_GID:" >> /etc/group
[ -s /etc/hosts ] || printf '127.0.0.1 localhost\\n::1 localhost\\n' > /etc/hosts
mkdir -p ${TOOLS}
cp -L "$(command -v socat)" ${TOOLS}/socat
env -i HOME=/root USER=root PATH="$TH_PATH" bash -lc 'set -a; [ -f /etc/environment ] && . /etc/environment; env -0' > ${ENV_FILE}
chown -hR 0:0 /usr /etc /var /opt /root /srv
chmod -R u+rwX /usr /etc /var /opt /root /srv
`;
