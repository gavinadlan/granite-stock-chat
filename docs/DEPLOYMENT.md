# 🚀 Deployment Guide

## Stock Market Chatbot - AWS Deployment

This guide will help you deploy the Stock Market Chatbot to AWS using Lambda and API Gateway.

## Prerequisites

### 1. AWS Account
- Create an AWS account at [aws.amazon.com](https://aws.amazon.com)
- Set up billing information (free tier available)

### 2. AWS CLI
```bash
# Install AWS CLI
brew install awscli  # macOS
# or download from: https://aws.amazon.com/cli/

# Verify installation
aws --version
```

### 3. AWS Credentials
```bash
# Configure AWS credentials
aws configure
# Enter your AWS Access Key ID
# Enter your AWS Secret Access Key
# Enter your default region (us-east-1)
# Enter your default output format (json)
```

### 4. Node.js & npm
```bash
# Install Node.js (if not already installed)
# Download from: https://nodejs.org/
```

## Deployment Steps

### 1. Secrets

API keys are **never** stored in the repo or in the frontend bundle. Each stage reads them from
**AWS SSM Parameter Store** (SecureString) when you run `serverless deploy`.

| Parameter | Used for |
|---|---|
| `/stockai/<stage>/replicate-api-key` | IBM Granite via Replicate (projection, chat fallback) |
| `/stockai/<stage>/news-api-key` | NewsAPI |
| `/stockai/<stage>/watsonx-api-key` | IBM watsonx.ai API key (SecureString), chat |
| `/stockai/<stage>/watsonx-project-id` | watsonx.ai project id (String) |
| `/stockai/<stage>/watsonx-url` | watsonx.ai regional URL (String), e.g. `https://us-south.ml.cloud.ibm.com` |
| `/stockai/<stage>/llm-provider` | Chat provider (String): `watsonx` or `replicate` |
| `/stockai/<stage>/llm-models` | watsonx models in order of preference (String, comma separated). On 429, 5xx or a 10 s timeout the chat tries the next one (docs/AI.md). Dev: `ibm/granite-4-h-small,meta-llama/llama-3-3-70b-instruct,mistralai/mistral-small-3-1-24b-instruct-2503` |

The five chat parameters must exist before any deploy or `serverless package`.

The daily chat quota is not a secret: `FREE_CHAT_DAILY` (default 30) is read from the shell environment when you deploy, e.g. `FREE_CHAT_DAILY=50 npm run deploy:dev -w backend`. Create them without the value
ever appearing in your shell history (`read -rs` prompts silently):
```bash
STAGE=dev
read -rs WX_KEY && aws ssm put-parameter --region us-east-1 --type SecureString --overwrite \
  --name "/stockai/$STAGE/watsonx-api-key" --value "$WX_KEY" && unset WX_KEY
read -r WX_PROJECT && aws ssm put-parameter --region us-east-1 --type String --overwrite \
  --name "/stockai/$STAGE/watsonx-project-id" --value "$WX_PROJECT"
aws ssm put-parameter --region us-east-1 --type String --overwrite \
  --name "/stockai/$STAGE/watsonx-url" --value "https://us-south.ml.cloud.ibm.com"
aws ssm put-parameter --region us-east-1 --type String --overwrite \
  --name "/stockai/$STAGE/llm-provider" --value "watsonx"
aws ssm put-parameter --region us-east-1 --type String --overwrite \
  --name "/stockai/$STAGE/llm-models" \
  --value "ibm/granite-4-h-small,meta-llama/llama-3-3-70b-instruct,mistralai/mistral-small-3-1-24b-instruct-2503"
```

Create or rotate a secret:
```bash
aws ssm put-parameter --region us-east-1 --type SecureString --overwrite \
  --name "/stockai/dev/replicate-api-key" --value "<NEW_KEY>"
# then redeploy so Lambda picks up the new value
npm run deploy:dev
```

Notes:
- Values are resolved **at deploy time** and stored in the Lambda configuration (visible to anyone with
  `lambda:GetFunctionConfiguration`). Lambda itself needs no SSM permission. A later task (S1-09) can switch
  to fetching at runtime with Powertools Parameters.
- `npm run offline` resolves the same SSM parameters, so it needs AWS credentials for the `dev` stage.
- Rotation checklist: create new key at the provider → `put-parameter` → deploy → verify → revoke old key.

### 2. Install Backend Dependencies

```bash
cd backend
npm install
```

### 3. Deploy to AWS

```bash
# Deploy to development environment
npm run deploy:dev

# Or deploy directly
npx serverless deploy --stage dev
```

### 4. Get API Gateway URL

After successful deployment, you'll see output like:

```
endpoints:
  GET - https://abc123def4.execute-api.us-east-1.amazonaws.com/v1/quote
  GET - https://abc123def4.execute-api.us-east-1.amazonaws.com/stock-price
  GET - https://abc123def4.execute-api.us-east-1.amazonaws.com/v1/projection
  ...
```

The API is an HTTP API on the `$default` stage: there is no `/dev` prefix. Each stage (dev, prod) is a
separate API with its own id. The base URL is also in the stack output `HttpApiUrl`.

### 5. Update Frontend Configuration

Create `.env.local` in the `frontend` folder:

```bash
cd frontend
touch .env.local
```

Add the API Gateway URL and Cognito IDs (public values only, see `frontend/.env.example`):
```bash
VITE_API_URL=https://abc123def4.execute-api.us-east-1.amazonaws.com
VITE_AWS_REGION=us-east-1
VITE_USER_POOL_ID=us-east-1_XXXXXXXXX
VITE_USER_POOL_CLIENT_ID=XXXXXXXXXXXXXXXXXXXXXXXXXX
```
Never add third-party API keys to the frontend: they would be shipped to every visitor's browser.

### 6. Test Deployment

```bash
API=https://abc123def4.execute-api.us-east-1.amazonaws.com

# Public: 200
curl "$API/v1/quote?symbol=AAPL"

# Protected: 401 without a token, 200 with a Cognito access token
curl -i "$API/v1/projection?symbol=TSLA&timeframe=1w"
curl -H "Authorization: Bearer $TOKEN" "$API/v1/projection?symbol=TSLA&timeframe=1w"
```

### 7. Cutover from REST API to HTTP API (S1-02a, one time)

Deploying S1-02a replaces the REST API with an HTTP API in the same stack. **The old REST URL
(`.../dev/...`) stops working at once** and the new URL has a new id and no stage prefix. The live site
calls the dev stage, so keep the gap short (target < 10 minutes):

1. Have everything ready first: the PR branch checked out, an admin AWS profile, `frontend/.env.local` open,
   and the S3 bucket and CloudFront distribution ids at hand.
2. Deploy dev: `npm run deploy:dev -w backend`. Copy the new base URL from the output (`HttpApiUrl`).
3. Set `VITE_API_URL` in `frontend/.env.local` to the new URL (no `/dev`), then `npm run build -w frontend`.
4. Check that the bundle contains the new URL: `grep -l "<api-id>.execute-api" frontend/dist/assets/*.js`.
5. `aws s3 sync frontend/dist s3://<bucket> --delete`, then `aws cloudfront create-invalidation --distribution-id <id> --paths "/*"`.
6. Verify:
   - public routes answer 200 (`/v1/health`, `/v1/quote?symbol=AAPL`, `/v1/history?symbol=AAPL`);
   - `/v1/projection` without a token answers 401;
   - after signing in on the live site, an AI outlook in chat answers 200;
   - CORS from `https://stockai.gavinadlan.my.id`: response has a single `access-control-allow-origin`,
     including on the 401 (`curl -i -H "Origin: https://stockai.gavinadlan.my.id" "$API/v1/projection?symbol=AAPL"`);
   - preflight: `curl -i -X OPTIONS -H "Origin: https://stockai.gavinadlan.my.id" -H "Access-Control-Request-Method: GET" -H "Access-Control-Request-Headers: authorization" "$API/v1/projection"` answers 204 with the CORS headers.

**Rollback** (if a check fails and cannot be fixed quickly):

1. `git checkout main` (the commit before S1-02a) and `npm run deploy:dev -w backend`. The REST API comes back,
   but with a **new id**: take the URL from the deploy output (it ends in `/dev`).
2. Set `VITE_API_URL` to that URL, rebuild the frontend, sync S3 and invalidate CloudFront as above.
3. Cognito, the DynamoDB tables and their data are not touched by either direction (tables use `Retain`).

Prod follows the same steps once dev is verified.

## Production Deployment

### 1. Deploy to Production

```bash
cd backend
npm run deploy:prod
```

### 2. Update Frontend for Production

Update `.env.local` with production URL:
```bash
VITE_API_URL=https://<prod-api-id>.execute-api.us-east-1.amazonaws.com
```

### 3. Build Frontend for Production

```bash
cd frontend
npm run build
```

## Frontend Deployment Options

### Option 1: Vercel (Recommended)

1. Install Vercel CLI:
```bash
npm install -g vercel
```

2. Deploy from frontend folder:
```bash
cd frontend
vercel
```

3. Follow the prompts to configure deployment

### Option 2: Netlify

1. Install Netlify CLI:
```bash
npm install -g netlify-cli
```

2. Deploy from frontend folder:
```bash
cd frontend
npm run build
netlify deploy --prod --dir=dist
```

### Option 3: AWS S3 + CloudFront

1. Create S3 bucket for static hosting
2. Upload built files from `frontend/dist`
3. Configure CloudFront distribution
4. Set up custom domain (optional)

## Monitoring & Logs

### View Lambda Logs

```bash
cd backend
npm run logs -- -f stockPrice
npm run logs -- -f aiPrediction
npm run logs -- -f technicalAnalysis
npm run logs -- -f marketNews
```

### AWS Console Monitoring

1. Go to AWS Lambda console
2. Select your function
3. Click on "Monitor" tab
4. View metrics, logs, and traces

## Troubleshooting

### Common Issues

1. **AWS CLI not configured**
   ```bash
   aws configure
   ```

2. **Permission denied**
   - Ensure AWS user has Lambda, API Gateway, and IAM permissions
   - Check IAM policies

3. **Environment variables not set**
   - Verify the SSM parameters exist for the stage (`aws ssm get-parameters-by-path --path /stockai/dev/`)
   - Check all API keys are valid

4. **Deploy failed**
   ```bash
   # Check deployment status
   npx serverless info
   
   # Check logs
   npx serverless logs -f functionName
   ```

5. **CORS errors**
   - CORS is answered by API Gateway (`provider.httpApi.cors`); allowed origins are `custom.allowedOrigins.<stage>` in serverless.yml
   - Handlers must not add `Access-Control-*` headers (a duplicate header makes browsers reject the response)
   - Check browser console for specific errors

6. **401 on the AI outlook**
   - The route needs a Cognito access token; sign in again (tokens expire)
   - serverless-offline does not verify JWTs by default, so this route answers 401 locally

### Debug Commands

```bash
# Check deployment status
npx serverless info

# Invoke function locally
npx serverless invoke -f stockPrice --data '{"symbol":"AAPL"}'

# View function logs
npx serverless logs -f stockPrice --tail

# Remove deployment
npx serverless remove
```

## Cost Optimization

### AWS Free Tier (12 months)
- **Lambda**: 1M requests/month
- **API Gateway**: 1M API calls/month
- **CloudWatch Logs**: 5GB/month

### After Free Tier
- **Lambda**: $0.20 per 1M requests
- **API Gateway**: $3.50 per 1M API calls
- **CloudWatch Logs**: $0.50 per GB

### Cost Optimization Tips

1. **Use appropriate memory sizes** for Lambda functions
2. **Set reasonable timeouts** to avoid unnecessary charges
3. **Monitor usage** with AWS Cost Explorer
4. **Use CloudWatch alarms** for cost alerts

## Security Best Practices

1. **Environment Variables**: Never commit API keys to version control
2. **IAM Permissions**: Use least privilege principle
3. **API Gateway**: Enable throttling and rate limiting
4. **Lambda**: Use VPC if accessing private resources
5. **Monitoring**: Set up CloudWatch alarms for errors

## Scaling Considerations

1. **Lambda Concurrency**: Default limit is 1000 concurrent executions
2. **API Gateway**: Handles up to 10,000 requests per second
3. **Database**: Consider DynamoDB for persistent storage
4. **Caching**: Use CloudFront for static assets

## Backup & Recovery

1. **Code**: Store in version control (Git)
2. **Configuration**: Use Infrastructure as Code (serverless.yml)
3. **Data**: Regular backups if using databases
4. **Monitoring**: Set up automated alerts

## Support

For deployment issues:
1. Check AWS documentation
2. Review serverless framework docs
3. Check project GitHub issues
4. Contact AWS support (if on paid plan)

---

**Happy Deploying! 🚀**
