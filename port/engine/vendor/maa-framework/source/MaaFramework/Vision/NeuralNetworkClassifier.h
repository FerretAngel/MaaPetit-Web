#pragma once

#include <ostream>
#include <vector>

#ifdef MAA_BROWSER_ENGINE
#include "Resource/BrowserNNResMgr.h"
#else
#include <onnxruntime/onnxruntime_cxx_api.h>
#endif

#include "MaaUtils/JsonExt.hpp"
#include "VisionBase.h"
#include "VisionTypes.h"

#include "Common/Conf.h"

MAA_VISION_NS_BEGIN

struct NeuralNetworkClassifierResult
{
    size_t cls_index = SIZE_MAX;
    std::string label;
    cv::Rect box { };
    double score = 0.0;
    std::vector<float> raw;
    std::vector<float> probs;

    MEO_JSONIZATION(cls_index, label, box, score);
};

class NeuralNetworkClassifier
    : public VisionBase
    , public RecoResultAPI<NeuralNetworkClassifierResult>
{
public:
    NeuralNetworkClassifier(
        cv::Mat image,
        std::vector<cv::Rect> rois,
        NeuralNetworkClassifierParam param,
#ifdef MAA_BROWSER_ENGINE
        std::shared_ptr<MAA_RES_NS::BrowserClassifierSession> session,
#else
        std::shared_ptr<Ort::Session> session,
        const Ort::MemoryInfo& memory_info,
#endif
        std::string name = "");

#ifdef MAA_BROWSER_ENGINE
    bool backend_failed() const { return backend_failed_; }
#endif
private:
    void analyze();

    Result classify() const;

    void add_results(ResultsVec results, const std::vector<std::variant<int, std::string>>& expected);
    void cherry_pick();

private:
    cv::Mat draw_result(const Result& res) const;
    void sort_(ResultsVec& results) const;

    void init_expected_indices();

private:
    const NeuralNetworkClassifierParam param_;
#ifdef MAA_BROWSER_ENGINE
    std::shared_ptr<MAA_RES_NS::BrowserClassifierSession> session_ = nullptr;
    bool backend_failed_ = false;
#else
    std::shared_ptr<Ort::Session> session_ = nullptr;
    const Ort::MemoryInfo& memory_info_;
#endif

    std::vector<int> expected_indices_;
};

MAA_VISION_NS_END
