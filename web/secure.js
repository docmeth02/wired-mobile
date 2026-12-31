/// Leads to the encrypted page. Without encryption there is no camera, no service worker and no key, and older versions of Safari
/// try that first when somebody types the address.
export default {
	async fetch(request, environment) {
		const address = new URL(request.url);

		if (address.protocol === "http:") {
			address.protocol = "https:";

			return Response.redirect(address, 301);
		}

		const answer = await environment.FILES.fetch(request);
		const response = new Response(answer.body, answer);

		// The browser goes there by itself from now on, for a year.
		response.headers.set("Strict-Transport-Security", "max-age=31536000");
		// No other page may show the app inside of itself. The page can't say that in its own rules.
		response.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
		response.headers.set("X-Content-Type-Options", "nosniff");
		response.headers.set("Referrer-Policy", "no-referrer");

		return response;
	},
};
