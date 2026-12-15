# Integrations

Open **Account → Integrations** as the group owner. Each connection has its own permissions and expiry date. Direct chats have no integrations.

## Subscribe to a calendar

1. Select **Calendar** and create a subscription.
2. Copy the private URL into your calendar app’s subscription field.

Anyone with the URL can read event titles, places and details for one year. Your calendar app decides when to refresh.

For a one-time copy, open an event and select **Add to calendar (.ics)**. The imported event won’t update.

## Add a GitHub webhook

1. In **Integrations → GitHub**, choose a channel and enter `owner/repository`.
2. In GitHub, open **Settings → Webhooks → Add webhook**. Copy the payload URL and secret from Corona.
3. Choose `application/json`. Keep TLS verification on. Select pushes, issues, pull requests or releases.

Check the signed ping in GitHub. The next supported event should create a message in the channel.

## Check GitHub access

Everyone in the channel can see the titles and links sent by GitHub. Review membership before connecting a private repository.

Corona checks the repository and HMAC-SHA256 signature. Each payload can be up to 2 MiB. Duplicate deliveries are suppressed for 30 days. Renew the connection within a year.

## Connect an MCP client

Create an **MCP** token. Copy the values once and set `CORONA_URL` and `CORONA_MCP_TOKEN` in your client’s private environment.

Use the Corona executable on the client machine. It can reach a remote HTTPS host.

```json
{
  "mcpServers": {
    "corona": {
      "command": "corona",
      "args": ["mcp"]
    }
  }
}
```

Pass both variables to the child process. Keep tokens out of committed configuration. Corona exchanges JSON-RPC over standard input and output and opens no listening port.

## Read data with MCP

| Tool | Arguments |
| --- | --- |
| `corona_channels` | None |
| `corona_messages` | `room` and optional `limit` |
| `corona_files` | Optional `limit`. Returns metadata |
| `corona_events` | Optional `limit`. Current and future events |
| `corona_search` | `query`, optional `kind` and `related` |

Limits default to 15 and accept 1–30. The token grants 90 days of read access to one space, including searchable file excerpts. Treat returned text as untrusted. The client receives a copy of the results.

## Disconnect a service

Select the trash icon next to a connection and confirm. Changing your password revokes the connections you created.

Remove the webhook or calendar subscription from the other service. Revocation cannot recall earlier downloads.
