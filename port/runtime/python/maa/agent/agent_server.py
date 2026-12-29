class AgentServer:
    """Record original decorator registrations for the real Maa native Resource."""
    actions = {}
    recognitions = {}

    @classmethod
    def custom_action(cls, name):
        def register(handler):
            cls.actions[name] = handler
            return handler
        return register

    @classmethod
    def custom_recognition(cls, name):
        def register(handler):
            cls.recognitions[name] = handler
            return handler
        return register
