class ProviderError(Exception):
    """A provider failed or refused. `message` is shown to the user, so it never holds a URL or key."""

    def __init__(self, code, message, status=502):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
