// Register this function's address with Splitwise. Deploy it without JWT verification: the browser arrives with no login.
import { signInServer } from '../sign-in-server.ts';

Deno.serve((request) => signInServer.handleCallback(request));
