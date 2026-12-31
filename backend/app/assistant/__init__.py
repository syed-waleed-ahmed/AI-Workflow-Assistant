"""The assistant of the builder: it proposes changes to a draft, and a person accepts or rejects them."""

# The most requests to the model that one request of a person makes: the answer and two repairs.
CALLS_PER_REQUEST = 3
