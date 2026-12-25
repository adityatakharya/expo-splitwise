// The address your app calls (serverUrl in createSplitwiseLink).
import { signInServer } from '../sign-in-server.ts';

Deno.serve((request) => signInServer.handleAction(request));
