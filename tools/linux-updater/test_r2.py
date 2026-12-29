"""Offline interoperability check for the real boto3 client. No AWS or Cloudflare I/O."""
import base64
import io
import json
import os
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from botocore.response import StreamingBody
from botocore.stub import Stubber

from release import remote_feed_condition
from server import r2_client


def check_worker_feed(client, bucket):
    key = "jve/beta.json"
    params = {"Bucket": bucket, "Key": key}
    manifest = json.dumps({"payload": base64.b64encode(b'{"build":202}').decode()}).encode()

    def existing():
        return {"ETag": '"test"', "Body": StreamingBody(io.BytesIO(manifest), len(manifest))}

    with Stubber(client) as s3:
        s3.add_client_error("get_object", "NoSuchKey", http_status_code=404, expected_params=params)
        s3.add_response("get_object", existing(), params)
        s3.add_response("get_object", existing(), params)
        assert remote_feed_condition(client, bucket, key, 202) == {"IfNoneMatch": "*"}
        assert remote_feed_condition(client, bucket, key, 203) == {"IfMatch": '"test"'}
        try:
            remote_feed_condition(client, bucket, key, 202)
        except ValueError:
            pass
        else:
            raise AssertionError("remote feed accepted a repeated build number")
        s3.assert_no_pending_responses()


def main():
    account = "a"*32
    credentials = {"R2_ACCOUNT_ID":account, "R2_ACCESS_KEY_ID":"example",
                   "R2_SECRET_ACCESS_KEY":"test-only", "R2_BUCKET":"private-test",
                   "AWS_EC2_METADATA_DISABLED":"true"}
    with patch.dict(os.environ, credentials, clear=True):
        client, bucket = r2_client()
        link = client.generate_presigned_url("get_object",
                Params={"Bucket":bucket,"Key":"jve/" + "b"*64}, ExpiresIn=900)
    url = urlsplit(link)
    assert url.scheme == "https" and url.hostname == account + ".r2.cloudflarestorage.com"
    assert url.path == "/private-test/jve/" + "b"*64
    params = parse_qs(url.query)
    assert params["X-Amz-Expires"] == ["900"]
    assert params["X-Amz-Algorithm"] == ["AWS4-HMAC-SHA256"]
    assert "X-Amz-Signature" in params
    check_worker_feed(client, bucket)
    print("R2 SDK offline checks passed (presigned GET and conditional Worker feed publication)")


if __name__ == "__main__":
    main()
