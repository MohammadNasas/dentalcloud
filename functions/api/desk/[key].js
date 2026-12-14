import { handleConsole } from '../../_lib/ownerConsole.js'

// SHA-256 of an independent random 256-bit path. No login secret in this deployment.
export const onRequest = context => handleConsole(context, '81f72fa91250a0fd72eb1cc412dd107e5179f4e951ca79bfb7f562b95da23e13')
