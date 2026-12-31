// How changes get into the Harness repository: through a PR on a code platform; a repository kept on this machine has
// no PRs, so changes are pushed to main and approved by an administrator (D-87).
const isLocal = (url: string) => url.startsWith('team-harness://');

/** From when a change counts. */
export const landed = (url: string) => (isLocal(url) ? 'After it is pushed' : 'After it is merged');

/** The submit step in the skills. report: what has to be stated; why: why someone has to look at it. */
export const submitStep = (url: string, report: string, why: string) =>
  isLocal(url)
    ? `Before pushing, state in your answer ${report}. This repository is kept on the machine of the service and has no PRs, so a push to main takes effect directly. Because ${why}, push only once the requester clearly asks for it to take effect. If you lack access, an admin is asked for approval automatically.`
    : `Open a PR that states ${report}. Leave the merge to others: ${why}.`;

export const docsText = (docs: string, url: string) => `# Team documents

${docs}/ holds the documents the team keeps in docs/ of the Harness repository. Look there first for business background, processes and conventions. To change them, ${isLocal(url) ? `clone ${url} and push to main; if you lack access, an admin is asked for approval automatically` : 'open a PR in the Harness repository'}.`;
