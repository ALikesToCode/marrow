#!/usr/bin/env node
// The done-checker MCP server over stdio. Node 22.18 or later runs the TypeScript source directly.
import { main } from '../src/mcp-server.ts';

await main();
