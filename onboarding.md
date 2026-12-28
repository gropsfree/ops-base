# Onboarding

At any time you can ask the developers for help: to make the skins, nodes, supernodes, and agentic engineering functions you need.

The MCP server gives you the list of the `ops-catalog` catalog. The host saves the catalog read token `OPS_CATALOG_READ_TOKEN` as a personal Runtime Secret in Cursor Cloud. The token is not written to git, to the chat, or to `ops-base`. You get the bodies of nodes, supernodes, and generative agents through one temporary GitHub repository per request. Your agent sends a webhook with the list of artifacts, the subscription is checked, and only the requested artifacts are copied into the repository, with a read-only deploy key. After five minutes the repository and the key are deleted. A repeat is a new request. Details are in `README.md`. You do not clone `ops-catalog` itself.

The subscription key is issued by hand, once, and not in a shared chat. Delivery rejects an inactive or unknown key: `api key is invalid` or `subscription is inactive`. The key is not written to git, to the chat, or to `ops-base`.

Your agent may offer to write to the consultants. This offer says plainly that nothing is sent unless you click the confirmation button. The help message goes out only after this click. Without your request, nothing goes to outside accounts: only the help message is sent, after your explicit confirmation.
