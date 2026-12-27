# Security policy

## Reporting a vulnerability

Report vulnerabilities privately through GitHub's private vulnerability reporting: open the
[Security tab](https://github.com/CarlosIvanSoto/sabre/security) of this repository and choose
**Report a vulnerability**.

Do not open a public issue or pull request, and do not discuss the details in public, while the
vulnerability is unfixed.

Please include:

- the version of `sabre-client` and the runtime you use;
- what an attacker could do, and under which conditions;
- steps or code that reproduce it, preferably with a mocked `fetch`.

**Never include real credentials, access tokens, passenger data, record locators or ticket numbers**,
not even in a private report. Replace them with made-up values. If a credential may have been
exposed, rotate it.

## Scope

This policy covers the `sabre-client` package and this repository. `sabre-client` is an independent
project, not an official Sabre product: report vulnerabilities in Sabre's own services or APIs to
Sabre.
