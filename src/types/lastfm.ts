export type LastfmClientOptions = {
  apiKey: string;
  fetch?: typeof fetch;
};

export type LastfmResult<T> =
  | { data: T }
  | { error: "rejected" | "invalid_response" | "unavailable" };

export type LastfmSession = {
  key: string;
  name: string;
};

export type LastfmProfile = {
  registered: string;
  name: string;
  image: string | undefined;
  profileUrl: string;
};
