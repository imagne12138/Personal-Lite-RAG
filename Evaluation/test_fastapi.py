import requests

res = requests.post(
    "http://127.0.0.1:8001/invoke",
    json={"query": "What is Dickens about?"}
)

print(res.json())
