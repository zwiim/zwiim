# Zwiim

Zwiim runs coding agents on the person's machine and lets them steer it from
other devices.

## Language

### Connectors

**Connector**:
A service the person adds so agents can use its tools.
_Avoid_: Connection (that word is kept for agents and the network), integration, MCP server

**Connector UI**:
Anything a Connector shows the person beyond plain tool results, drawn either from an MCP App or from A2UI.
_Avoid_: Sandbox UI, app view

**Agent UI**:
A2UI that an agent shows the person in a session, without a Connector.
_Avoid_: Generative UI

**MCP App**:
A web page a Connector ships with its tools (MCP Apps extension), shown as Connector UI.
_Avoid_: Widget, plugin

**A2UI**:
A JSON description of a UI that Zwiim draws with its own components; never carries code.
_Avoid_: Agentic UI
