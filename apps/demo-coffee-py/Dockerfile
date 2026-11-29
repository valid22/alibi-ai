FROM python:3.12-slim

WORKDIR /app

# Install SDK first for better layer caching
COPY python/alibi_sdk /opt/alibi_sdk
RUN pip install --no-cache-dir -e "/opt/alibi_sdk[plugins]"

COPY apps/demo-coffee-py/requirements.txt /tmp/requirements.txt
# Strip the editable SDK line (already installed)
RUN grep -v '^-e ' /tmp/requirements.txt > /tmp/reqs.txt \
  && pip install --no-cache-dir -r /tmp/reqs.txt

COPY apps/demo-coffee-py/app /app/app

ENV PYTHONUNBUFFERED=1
EXPOSE 4200

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "4200"]
