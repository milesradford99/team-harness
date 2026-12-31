// Most commands of cloud vendors are "product action", and the first word of the action shows whether it reads or
// writes. All of them share these lists; differences are in their own files (D-79).

const second = (words: string) => words.split(' ').map((w) => `* ${w}`);

/** Such as `ecs DescribeInstances`. */
export const READ_CAMEL = second('Describe* Get* List* Query* Search*');
/** Such as `ec2 describe-instances`. */
export const READ_KEBAB = second('describe-* get-* list-* query-* search-*');
/** Sounds like reading but returns secrets, so it counts as writing. */
export const SECRET_CAMEL = second('*Secret* *Password* *Token* *Credential* *Kubeconfig* *ApiKey* *Decrypt*');
export const SECRET_KEBAB = second('*secret* *password* *token* *credential* *kubeconfig* *api-key* *decrypt*');
