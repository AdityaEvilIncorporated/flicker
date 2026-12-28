/** Pages Function on `/api/*` of every site: hands the request to the Worker unchanged. */
export const onRequest = ({ request, env }) => env.API.fetch(request);
